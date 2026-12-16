import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { Canvas, ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import { Bvh, OrbitControls, Stars, TransformControls, useCursor } from '@react-three/drei';
import { easing } from 'maath';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  AmmoCrafterSpec,
  AmmoVariantId,
  BvhExplodeMode,
  CameraPresetView,
  IkAnchorId,
  ImportedPartTagsMap,
  InspectablePartMeta,
  LabCommandHandle,
  ModularLoadout,
  MovablePartId,
  PartOffsetsMap,
  SightZeroPresetM,
  SimTelemetry,
  WeaponArchetypeId,
  WorkspaceMode,
} from '../types/physicsSchema';
import {
  useArmoryStore,
  useShallow,
  type UploadedGlbAsset,
} from '../store/useArmoryStore';
import { audioSynth } from '../engine/audioSynth';
import {
  computeWeaponBarrelBallistics,
  getDefaultZeroForOptic,
  getZeroTargetBullseye,
  solveBallisticZero,
  type ProjectileSweepHit,
} from '../engine/ballistics';
import { buildTriangleBvh } from '../engine/bvhExploder';
import { validateWeaponSiBounds } from '../engine/assemblyVerifier';
import { disposeObjectTree } from '../engine/dispose';
import {
  collectMaterialTextures,
  collectObject3DTextures,
  createAmmoBillboardResources,
  createArmoryMaterials,
  disposeObject3DResources,
} from '../engine/materials';
import { bindWebGLContextListeners } from '../engine/webglContext';
import { buildSegmentedUploadedScene } from '../engine/meshSegmenter';
import {
  buildAmmoLodChain,
  buildAmmoLodSet,
  buildWeaponRig,
  BuiltWeaponRig,
  countObjectTriangles,
  ExplodableAssemblyPart,
} from '../engine/proceduralGeometry';
import {
  advanceFixedSimulation,
  computeEffectiveMagCapacity,
  createEmptySimEvents,
  createInitialSimState,
  createSeededRng,
  stepSimFrame30Fps,
  triggerSimFire,
  triggerSimRack,
  triggerSimReload,
  type FixedArmorySimState,
  type ShotSpawnOrigin,
  type SimStepEvents,
} from '../engine/simSolver';
import {
  getAllArchetypeJoints,
  IMPORTED_ROLE_SPECS,
  WEAPON_ARCHETYPES,
} from '../engine/weaponSpecs';
import {
  isSpatialUiPointerActive,
  setGizmoLiveReadout,
  SpatialGizmoHud,
  SpatialPartMenuCard,
} from './SpatialUikitHud';
import { BallisticLaser } from './ballisticLaser';
import { PipScopeOptic, RangeLaneHandle, RangeTargetLane } from './pipScopeOptic';

const MAX_CASINGS = 1200;
const MAX_PROJECTILES = 96;
const MAX_IMPACT_SHARDS = 160;
const FLOOR_Y = -0.32;

// Pre-allocated scratch math helpers (reused in useFrame and pointer handlers)
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3(1, 1, 1);
const _boltScale = new THREE.Vector3(1, 1, 1);
const _unitZ = new THREE.Vector3(0, 0, 1);
const _velDir = new THREE.Vector3(0, 0, 1);
const _projColor = new THREE.Color();
const _shardColor = new THREE.Color();
const _worldPos = new THREE.Vector3();
const _sightPos = new THREE.Vector3();
const _sightQuat = new THREE.Quaternion();
const _sightFwd = new THREE.Vector3();
const _sightUp = new THREE.Vector3();
const _sightRight = new THREE.Vector3();
const _laserOriginPos = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _prevCamPos = new THREE.Vector3();
const _tmpBox3 = new THREE.Box3();
const _boxCenter = new THREE.Vector3();
const _boxSize = new THREE.Vector3();
const _menuAnchorVec = new THREE.Vector3();
const _hoverBright = new THREE.Color(0xffffff);
const _selBright = new THREE.Color(0xbae6fd);
const _muzzleQuat = new THREE.Quaternion();
const _muzzleFwd = new THREE.Vector3();
const _adsPos = new THREE.Vector3();
const _adsQuat = new THREE.Quaternion();
const _adsFwd = new THREE.Vector3();
const _adsLook = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  if (typeof document === 'undefined') return false;
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|Subzero|llvmpipe|Lavapipe|softpipe|Software|Basic Render/i.test(gpu);
}

function disposeGroupGeometries(group: THREE.Object3D): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry) {
      obj.geometry.dispose();
    }
  });
}

function WebGLContextLifecycle({ onChange }: { onChange: (lost: boolean) => void }): null {
  const gl = useThree((state) => state.gl);
  useEffect(() => bindWebGLContextListeners(gl.domElement, onChange), [gl, onChange]);
  return null;
}

export type { UploadedGlbAsset };

interface ParsedExternalModel {
  root: THREE.Group;
  assemblyParts: ExplodableAssemblyPart[];
  materials: THREE.Material[];
  segmentsById: Map<string, THREE.Mesh>;
  originalMaterials: Map<string, THREE.Material | THREE.Material[]>;
  dispose: () => void;
}

interface OpenSpatialMenuState {
  meta: InspectablePartMeta;
  anchorPos: [number, number, number];
}

interface CasingParticle {
  active: boolean;
  px: number; py: number; pz: number;
  vx: number; vy: number; vz: number;
  rx: number; ry: number; rz: number;
  avx: number; avy: number; avz: number;
  bounces: number;
  resting: boolean;
}

interface DroppedMagBody {
  mesh: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  angVel: THREE.Vector3;
  life: number;
}

interface ImpactShardParticle {
  active: boolean;
  px: number; py: number; pz: number;
  vx: number; vy: number; vz: number;
  rx: number; ry: number; rz: number;
  avx: number; avy: number; avz: number;
  sx: number; sy: number; sz: number;
  cr: number; cg: number; cb: number;
  age: number;
  maxLife: number;
  gravityScale: number;
}

interface VisualRigState {
  casingWriteIdx: number;
  activeCasingCount: number;
  prevProjCount: number;
  shardWriteIdx: number;
  prevShardCount: number;
  lod0Count: number;
  lod1Count: number;
  lod2Count: number;
  casings: CasingParticle[];
  shards: ImpactShardParticle[];
  droppedMags: DroppedMagBody[];
  impactFlashTimer: number;
  impactFlashPos: THREE.Vector3;
  impactFlashColor: THREE.Color;
  camLerpPos: THREE.Vector3 | null;
  camLerpTarget: THREE.Vector3 | null;
  telemetryAccum: number;
  explodeCurrent: number;
  recoilZ: number;
  recoilPitch: number;
  lastAppliedExplode: number;
  lastAppliedMode: BvhExplodeMode;
  lastGizmoKey: string;
  lastGizmoX: number;
  lastGizmoY: number;
  lastGizmoZ: number;
  lastGizmoCamDist: number;
  cosmeticRng: () => number;
}

function createInitialVisualRigState(): VisualRigState {
  return {
    casingWriteIdx: 0,
    activeCasingCount: 0,
    prevProjCount: 0,
    shardWriteIdx: 0,
    prevShardCount: 0,
    lod0Count: 0,
    lod1Count: 0,
    lod2Count: 0,
    casings: Array.from({ length: MAX_CASINGS }, () => ({
      active: false,
      px: 0,
      py: -10,
      pz: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      avx: 0,
      avy: 0,
      avz: 0,
      bounces: 0,
      resting: false,
    })),
    shards: Array.from({ length: MAX_IMPACT_SHARDS }, () => ({
      active: false,
      px: 0,
      py: -10,
      pz: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      avx: 0,
      avy: 0,
      avz: 0,
      sx: 0.01,
      sy: 0.01,
      sz: 0.01,
      cr: 1,
      cg: 1,
      cb: 1,
      age: 0,
      maxLife: 0.4,
      gravityScale: 1,
    })),
    droppedMags: [],
    impactFlashTimer: 0,
    impactFlashPos: new THREE.Vector3(0, -10, 0),
    impactFlashColor: new THREE.Color(0xffb454),
    camLerpPos: null,
    camLerpTarget: null,
    telemetryAccum: 0,
    explodeCurrent: 0,
    recoilZ: 0,
    recoilPitch: 0,
    lastAppliedExplode: -1,
    lastAppliedMode: 'assembly',
    lastGizmoKey: '',
    lastGizmoX: Number.NaN,
    lastGizmoY: Number.NaN,
    lastGizmoZ: Number.NaN,
    lastGizmoCamDist: Number.NaN,
    cosmeticRng: createSeededRng(0xdecafbad),
  };
}

function isJointSpringMoving(j: { pos: number; vel: number; target: number }): boolean {
  return Math.abs(j.vel) > 0.001 || Math.abs(j.pos - j.target) > 0.0005;
}

function applyCanonicalRigTransforms(
  rig: BuiltWeaponRig,
  externalModel: ParsedExternalModel | null,
  movablePartIds: readonly MovablePartId[],
  pOffsets: PartOffsetsMap,
  pScales: PartOffsetsMap,
  activeDragPartId: MovablePartId | null,
  explodeFactor: number
): void {
  if (externalModel) {
    const parts = externalModel.assemblyParts;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      part.node.position.copy(part.basePos).addScaledVector(part.explodeOffset, explodeFactor);
    }
    return;
  }

  for (let i = 0; i < movablePartIds.length; i++) {
    const pid = movablePartIds[i];
    if (pid === activeDragPartId) continue;
    const node = rig.movableParts[pid];
    const base = rig.basePositions[pid];
    if (!node || !base) continue;
    const off = pOffsets[pid];
    const sc = pScales[pid];
    node.position.set(
      base.x + (off ? off[0] : 0),
      base.y + (off ? off[1] : 0),
      base.z + (off ? off[2] : 0)
    );
    node.scale.set(sc ? sc[0] : 1, sc ? sc[1] : 1, sc ? sc[2] : 1);
  }

  if (rig.triggerBarNode && rig.basePositions.Trigger_TransferBar) {
    rig.triggerBarNode.position.copy(rig.basePositions.Trigger_TransferBar);
  }
  if (rig.searNode && rig.basePositions.Sear_Revolute) {
    rig.searNode.position.copy(rig.basePositions.Sear_Revolute);
  }
  if (rig.hammerNode && rig.basePositions.Hammer_Revolute) {
    rig.hammerNode.position.copy(rig.basePositions.Hammer_Revolute);
  }

  for (let i = 0; i < rig.assemblyParts.length; i++) {
    const part = rig.assemblyParts[i];
    const pid = part.node.userData.movablePartId as MovablePartId | undefined;
    if (pid && pid === activeDragPartId) continue;
    const off = pid ? pOffsets[pid] : undefined;
    part.node.position.set(
      part.basePos.x + (off ? off[0] : 0) + part.explodeOffset.x * explodeFactor,
      part.basePos.y + (off ? off[1] : 0) + part.explodeOffset.y * explodeFactor,
      part.basePos.z + (off ? off[2] : 0) + part.explodeOffset.z * explodeFactor
    );
  }
}

function scheduleAfterSoftwareDraw(
  renderer: THREE.WebGLRenderer,
  timerRef: { current: number | null },
  onReady: () => void
): void {
  if (timerRef.current !== null) return;
  const ctx = renderer.getContext();
  if (
    typeof WebGL2RenderingContext !== 'undefined' &&
    ctx instanceof WebGL2RenderingContext
  ) {
    const sync = ctx.fenceSync(ctx.SYNC_GPU_COMMANDS_COMPLETE, 0);
    ctx.flush();
    if (sync) {
      const poll = () => {
        if (ctx.isContextLost()) {
          timerRef.current = null;
          return;
        }
        const status = ctx.getSyncParameter(sync, ctx.SYNC_STATUS);
        if (status === ctx.UNSIGNALED) {
          timerRef.current = window.setTimeout(poll, 5);
        } else {
          ctx.deleteSync(sync);
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            onReady();
          }, 48);
        }
      };
      timerRef.current = window.setTimeout(poll, 5);
      return;
    }
  }
  timerRef.current = window.setTimeout(() => {
    timerRef.current = null;
    onReady();
  }, 48);
}

function resolveInspectableHit(
  obj: THREE.Object3D | null,
  rig: BuiltWeaponRig | null,
  externalModel: ParsedExternalModel | null
): { meta: InspectablePartMeta; targetNode: THREE.Object3D } | null {
  let curr: THREE.Object3D | null = obj;
  let foundMeta: InspectablePartMeta | null = null;
  let metaOwner: THREE.Object3D | null = null;

  while (curr) {
    if (curr.userData?.inspectMeta) {
      foundMeta = curr.userData.inspectMeta as InspectablePartMeta;
      metaOwner = curr;
      break;
    }
    curr = curr.parent;
  }

  if (!foundMeta || !metaOwner) return null;

  if (foundMeta.importedSegmentId && externalModel) {
    const segMesh = externalModel.segmentsById.get(foundMeta.importedSegmentId);
    if (segMesh) return { meta: foundMeta, targetNode: segMesh };
  }

  if (foundMeta.movablePartId && rig?.movableParts[foundMeta.movablePartId]) {
    return { meta: foundMeta, targetNode: rig.movableParts[foundMeta.movablePartId]! };
  }

  let topMatch = metaOwner;
  let p = metaOwner.parent;
  while (p) {
    const pm = p.userData?.inspectMeta as InspectablePartMeta | undefined;
    if (pm && pm.partKey === foundMeta.partKey) {
      topMatch = p;
    }
    p = p.parent;
  }

  return { meta: foundMeta, targetNode: topMatch };
}

function computeStablePartAnchor(
  targetNode: THREE.Object3D,
  hitPoint?: THREE.Vector3,
  bias: InspectablePartMeta['anchorBias'] = 'top'
): [number, number, number] {
  _tmpBox3.setFromObject(targetNode);
  _tmpBox3.getCenter(_boxCenter);
  _tmpBox3.getSize(_boxSize);
  const maxSpan = Math.max(_boxSize.x, _boxSize.y, _boxSize.z);
  if (hitPoint && maxSpan >= 0.16) {
    _menuAnchorVec.copy(hitPoint).lerp(_boxCenter, 0.35);
  } else {
    _menuAnchorVec.copy(_boxCenter);
  }
  // Place contextual toolbar cleanly outside the part's bounds so it never obscures the inspected mesh
  if (bias === 'bottom') {
    _menuAnchorVec.y = _tmpBox3.min.y - 0.026;
  } else if (bias === 'front') {
    _menuAnchorVec.y = _tmpBox3.max.y + 0.024;
    _menuAnchorVec.z = _tmpBox3.max.z + 0.016;
  } else if (bias === 'side') {
    _menuAnchorVec.x = _tmpBox3.max.x + 0.028;
    _menuAnchorVec.y = _tmpBox3.max.y + 0.018;
  } else {
    _menuAnchorVec.y = _tmpBox3.max.y + 0.028;
  }
  return [
    Number(_menuAnchorVec.x.toFixed(4)),
    Number(_menuAnchorVec.y.toFixed(4)),
    Number(_menuAnchorVec.z.toFixed(4)),
  ];
}

function createPartHighlighter() {
  const saved = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const hoverCache = new Map<THREE.Material, THREE.Material>();
  const selCache = new Map<THREE.Material, THREE.Material>();

  const getClone = (base: THREE.Material, mode: 'hover' | 'selected'): THREE.Material => {
    if (base instanceof THREE.ShaderMaterial) return base;
    const cache = mode === 'selected' ? selCache : hoverCache;
    const hit = cache.get(base);
    if (hit) return hit;
    const c = base.clone();
    if (c instanceof THREE.MeshStandardMaterial) {
      const hadBaseGlow =
        base instanceof THREE.MeshStandardMaterial &&
        base.emissive.r + base.emissive.g + base.emissive.b > 0.01;
      if (!hadBaseGlow) {
        if (mode === 'selected') {
          c.color.lerp(_hoverBright, 0.12);
          c.emissive.setHex(0x94a3b8);
          c.emissiveIntensity = 0.08;
        } else {
          c.color.lerp(_hoverBright, 0.2);
          c.emissive.setHex(0xe4e4e7);
          c.emissiveIntensity = 0.16;
        }
      }
    } else if ('color' in c && (c as THREE.MeshBasicMaterial).color instanceof THREE.Color) {
      (c as THREE.MeshBasicMaterial).color.lerp(
        mode === 'selected' ? _selBright : _hoverBright,
        mode === 'selected' ? 0.3 : 0.22
      );
    }
    cache.set(base, c);
    return c;
  };

  const restore = () => {
    saved.forEach((orig, mesh) => {
      mesh.material = orig;
    });
    saved.clear();
  };

  const clearClones = () => {
    restore();
    hoverCache.forEach((m) => m.dispose());
    selCache.forEach((m) => m.dispose());
    hoverCache.clear();
    selCache.clear();
  };

  const apply = (
    roots: (THREE.Object3D | null)[],
    hoverKey: string | null,
    selectedKey: string | null
  ) => {
    restore();
    if (!hoverKey && !selectedKey) return;
    for (const root of roots) {
      if (!root) continue;
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const pk = (obj.userData?.inspectMeta as InspectablePartMeta | undefined)?.partKey;
        if (!pk || (pk !== selectedKey && pk !== hoverKey)) return;
        const mode = pk === selectedKey ? 'selected' : 'hover';
        saved.set(obj, obj.material);
        if (Array.isArray(obj.material)) {
          obj.material = obj.material.map((m) => getClone(m, mode));
        } else if (obj.material) {
          obj.material = getClone(obj.material, mode);
        }
      });
    }
  };

  return { restore, clearClones, apply };
}

const StudioEnvironment: React.FC = () => {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmrem.dispose();
    return () => {
      scene.environment = null;
      envRT.dispose();
    };
  }, [gl, scene]);
  return null;
};

const CadWorkbenchFloor: React.FC = () => {
  const { gl } = useThree();
  const assets = useMemo(() => {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#161d2a';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.10)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= size; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(size, i);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(0.75, 0.75, size - 1.5, size - 1.5);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(28, 28);
    tex.anisotropy = gl.capabilities.getMaxAnisotropy();

    const alphaSize = 256;
    const alphaCanvas = document.createElement('canvas');
    alphaCanvas.width = alphaSize;
    alphaCanvas.height = alphaSize;
    const aCtx = alphaCanvas.getContext('2d')!;
    const half = alphaSize * 0.5;
    const grad = aCtx.createRadialGradient(half, half, half * 0.34, half, half, half);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(1, '#000000');
    aCtx.fillStyle = grad;
    aCtx.fillRect(0, 0, alphaSize, alphaSize);

    const alphaTex = new THREE.CanvasTexture(alphaCanvas);
    alphaTex.wrapS = THREE.ClampToEdgeWrapping;
    alphaTex.wrapT = THREE.ClampToEdgeWrapping;

    const geo = new THREE.PlaneGeometry(16, 16);
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      alphaMap: alphaTex,
      transparent: true,
      depthWrite: false,
      roughness: 0.94,
      metalness: 0,
      envMapIntensity: 0.12,
      flatShading: true,
    });
    return { tex, alphaTex, geo, mat };
  }, [gl]);

  useEffect(() => {
    return () => {
      assets.geo.dispose();
      assets.mat.dispose();
      assets.tex.dispose();
      assets.alphaTex.dispose();
    };
  }, [assets]);

  return (
    <group position={[0, FLOOR_Y, 0]}>
      <mesh geometry={assets.geo} material={assets.mat} rotation={[-Math.PI / 2, 0, 0]} receiveShadow />
    </group>
  );
};

interface SharedHelperGeometries {
  muzzleConeGeo: THREE.ConeGeometry;
  muzzleConeMat: THREE.MeshBasicMaterial;
  boltGeo: THREE.LatheGeometry;
  boltMat: THREE.MeshStandardMaterial;
  shardGeo: THREE.OctahedronGeometry;
  shardMat: THREE.MeshStandardMaterial;
  bvhLineMat: THREE.LineBasicMaterial;
  ammoBaseGeo: THREE.BoxGeometry;
  ammoBaseMat: THREE.MeshStandardMaterial;
  pedestalGeo8: THREE.CylinderGeometry;
  pedestalGeo6: THREE.CylinderGeometry;
  pedestalGeo3: THREE.CylinderGeometry;
  pedestalMat: THREE.MeshStandardMaterial;
  ikSphereGeo: THREE.SphereGeometry;
  ikSphereSelGeo: THREE.SphereGeometry;
  ikRingGeo: THREE.RingGeometry;
  ikRingMat: THREE.MeshBasicMaterial;
  ghostSegmentMat: THREE.MeshStandardMaterial;
  vacantSocketBoxGeo: THREE.BoxGeometry;
  vacantSocketEdgesGeo: THREE.EdgesGeometry;
  vacantSocketGhostMat: THREE.MeshBasicMaterial;
  vacantSocketEdgeMat: THREE.LineBasicMaterial;
  dispose: () => void;
}

function applyInstancedEmissiveHook(mat: THREE.MeshStandardMaterial, key: string): void {
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
        totalEmissiveRadiance *= vColor.rgb;
      #endif`
    );
  };
}

function createSharedHelperGeometries(): SharedHelperGeometries {
  const muzzleConeGeo = new THREE.ConeGeometry(0.022, 0.075, 6);
  const muzzleConeMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.85,
  });

  // Unit bore-filling bolt: tail at z = 0, ogive nose at z = 1, radius = 1, 8 crisp flat-shaded sides
  const boltGeo = new THREE.LatheGeometry(
    [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(1.0, 0),
      new THREE.Vector2(1.0, 0.85),
      new THREE.Vector2(0.56, 0.96),
      new THREE.Vector2(0, 1.0),
    ],
    8
  );
  boltGeo.rotateX(Math.PI / 2);
  boltGeo.computeVertexNormals();

  const boltMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 1.65,
    roughness: 0.24,
    metalness: 0.2,
    flatShading: true,
    toneMapped: false,
  });
  applyInstancedEmissiveHook(boltMat, 'khr-instanced-bolt-emissive');

  const shardGeo = new THREE.OctahedronGeometry(1, 0);
  const shardMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 0.95,
    roughness: 0.35,
    metalness: 0.25,
    flatShading: true,
  });
  applyInstancedEmissiveHook(shardMat, 'khr-instanced-shard-emissive');

  const bvhLineMat = new THREE.LineBasicMaterial({
    color: 0xa1a1aa,
    transparent: true,
    opacity: 0.55,
  });

  const ammoBaseGeo = new THREE.BoxGeometry(0.28, 0.012, 0.12);
  const ammoBaseMat = new THREE.MeshStandardMaterial({
    color: 0x18181b,
    roughness: 0.55,
    metalness: 0.45,
    flatShading: true,
  });
  const pedestalGeo8 = new THREE.CylinderGeometry(0.025, 0.028, 0.008, 8);
  const pedestalGeo6 = new THREE.CylinderGeometry(0.025, 0.028, 0.008, 6);
  const pedestalGeo3 = new THREE.CylinderGeometry(0.025, 0.028, 0.008, 3);
  const pedestalMat = new THREE.MeshStandardMaterial({
    color: 0x27272a,
    roughness: 0.45,
    metalness: 0.6,
    flatShading: true,
  });

  const ikSphereGeo = new THREE.SphereGeometry(0.0055, 8, 8);
  const ikSphereSelGeo = new THREE.SphereGeometry(0.0075, 8, 8);
  const ikRingGeo = new THREE.RingGeometry(0.011, 0.0135, 16);
  const ikRingMat = new THREE.MeshBasicMaterial({
    color: '#fafafa',
    side: THREE.DoubleSide,
    depthTest: false,
  });

  const ghostSegmentMat = new THREE.MeshStandardMaterial({
    color: 0x71717a,
    roughness: 0.65,
    metalness: 0.15,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    flatShading: true,
  });

  const vacantSocketBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const vacantSocketEdgesGeo = new THREE.EdgesGeometry(vacantSocketBoxGeo);
  const vacantSocketGhostMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
  });
  const vacantSocketEdgeMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.55,
  });

  return {
    muzzleConeGeo,
    muzzleConeMat,
    boltGeo,
    boltMat,
    shardGeo,
    shardMat,
    bvhLineMat,
    ammoBaseGeo,
    ammoBaseMat,
    pedestalGeo8,
    pedestalGeo6,
    pedestalGeo3,
    pedestalMat,
    ikSphereGeo,
    ikSphereSelGeo,
    ikRingGeo,
    ikRingMat,
    ghostSegmentMat,
    vacantSocketBoxGeo,
    vacantSocketEdgesGeo,
    vacantSocketGhostMat,
    vacantSocketEdgeMat,
    dispose: () => {
      muzzleConeGeo.dispose();
      muzzleConeMat.dispose();
      boltGeo.dispose();
      boltMat.dispose();
      shardGeo.dispose();
      shardMat.dispose();
      bvhLineMat.dispose();
      ammoBaseGeo.dispose();
      ammoBaseMat.dispose();
      pedestalGeo8.dispose();
      pedestalGeo6.dispose();
      pedestalGeo3.dispose();
      pedestalMat.dispose();
      ikSphereGeo.dispose();
      ikSphereSelGeo.dispose();
      ikRingGeo.dispose();
      ikRingMat.dispose();
      ghostSegmentMat.dispose();
      vacantSocketBoxGeo.dispose();
      vacantSocketEdgesGeo.dispose();
      vacantSocketGhostMat.dispose();
      vacantSocketEdgeMat.dispose();
    },
  };
}

const AMMO_PAYLOAD_NAMES: Record<AmmoCrafterSpec['payload'], string> = {
  'parabellum-9mm': '9x19mm',
  'acp-45': '.45 ACP',
  'magnum-44': '.44 Mag',
  'spire-556': '5.56x45mm',
  'rifle-762': '7.62x51mm',
  'hull-12ga': '12-Gauge Slug',
  'grenade-40mm': '40mm Round',
  'warhead-85mm': '85mm Rocket',
};

export interface ArmorySceneProps {
  ref?: React.Ref<LabCommandHandle>;
  hoverDomRef?: React.RefObject<HTMLSpanElement | null>;
  onTelemetry: (t: SimTelemetry) => void;
}

interface InnerSceneProps extends ArmorySceneProps {
  openMenuKeySignalRef: React.MutableRefObject<(() => void) | null>;
  clearHoverSignalRef: React.MutableRefObject<(() => void) | null>;
  aimDeltaSignalRef: React.MutableRefObject<((dx: number, dy: number) => void) | null>;
  isSoftwareGl: boolean;
}

const ConnectedPipScope: React.FC<{
  rig: BuiltWeaponRig;
  mats: ReturnType<typeof createArmoryMaterials>;
  active: boolean;
  isSoftwareGl: boolean;
}> = ({ rig, mats, active, isSoftwareGl }) => {
  const { optic, scopeZoom, zeroDistanceM, thermalPalette, adsMode, toggleAds } = useArmoryStore(
    useShallow((s) => ({
      optic: s.loadout.optic,
      scopeZoom: s.loadout.scopeZoom ?? 8,
      zeroDistanceM: s.loadout.zeroDistanceM ?? getDefaultZeroForOptic(s.loadout.optic),
      thermalPalette: s.loadout.thermalPalette ?? 'ironbow',
      adsMode: s.adsMode,
      toggleAds: s.toggleAds,
    }))
  );
  return (
    <PipScopeOptic
      rig={rig}
      mats={mats}
      optic={optic}
      scopeZoom={scopeZoom}
      zeroDistanceM={zeroDistanceM}
      thermalPalette={thermalPalette}
      adsMode={adsMode}
      active={active}
      isSoftwareGl={isSoftwareGl}
      onToggleAds={toggleAds}
    />
  );
};

const ConnectedBallisticLaser: React.FC<{
  rig: BuiltWeaponRig;
  rangeLaneRef: React.RefObject<RangeLaneHandle | null>;
  convergedTargetRef: React.RefObject<THREE.Vector3 | null>;
  visible: boolean;
}> = ({ rig, rangeLaneRef, convergedTargetRef, visible }) => {
  const { laserEnabled, boreRangefinderActive, wireframe } = useArmoryStore(
    useShallow((s) => ({
      laserEnabled: s.loadout.underbarrel === 'laser-lam' && s.loadout.laserActive !== false,
      boreRangefinderActive: s.loadout.optic === 'zoom-scope' || s.loadout.optic === 'thermal-ir',
      wireframe: s.tuning.uvInspectMode === 'wireframe',
    }))
  );
  return (
    <BallisticLaser
      rig={rig}
      rangeLaneRef={rangeLaneRef}
      laserEnabled={laserEnabled}
      boreRangefinderActive={boreRangefinderActive}
      convergedTargetRef={convergedTargetRef}
      visible={visible}
      wireframe={wireframe}
    />
  );
};

const ConnectedSpatialPartMenu: React.FC<{
  anchorPos: [number, number, number];
  meta: InspectablePartMeta;
  railSlotCount: number;
  onClose: () => void;
  onActuateMechanism: (meta: InspectablePartMeta) => void;
  onJumpNextUntagged: () => void;
}> = ({ anchorPos, meta, railSlotCount, onClose, onActuateMechanism, onJumpNextUntagged }) => {
  const state = useArmoryStore(
    useShallow((s) => ({
      archetypeId: s.archetypeId,
      loadout: s.loadout,
      ammoSpec: s.ammoSpec,
      tuning: s.tuning,
      moveGizmoEnabled: s.moveGizmoEnabled,
      gizmoMode: s.gizmoMode,
      selectedPart: s.selectedPart,
      importedPartTags: s.importedPartTags,
      ghostOtherSegments: s.ghostOtherSegments,
      updateLoadout: s.updateLoadout,
      updateAmmoSpec: s.updateAmmoSpec,
      updateTuning: s.updateTuning,
      selectIkAnchor: s.selectIkAnchor,
      selectPartGizmo: s.selectPartGizmo,
      assignImportedRole: s.assignImportedRole,
      toggleGhostOtherSegments: s.toggleGhostOtherSegments,
    }))
  );

  const activeImportedTag = meta.importedSegmentId
    ? state.importedPartTags[meta.importedSegmentId] ?? null
    : null;
  const untaggedCount = useMemo(
    () => Object.values(state.importedPartTags).filter((t) => t.role === 'untagged').length,
    [state.importedPartTags]
  );
  const resolvedMeta: InspectablePartMeta = useMemo(() => {
    if (meta.importedSegmentId && activeImportedTag) {
      const roleSpec = IMPORTED_ROLE_SPECS.find((r) => r.id === activeImportedTag.role);
      return {
        ...meta,
        displayName: activeImportedTag.customName || activeImportedTag.originalName,
        subtitle: roleSpec ? `Role: ${roleSpec.shortLabel}` : `src: ${activeImportedTag.originalName}`,
      };
    }
    return meta;
  }, [meta, activeImportedTag]);

  return (
    <SpatialPartMenuCard
      anchorPos={anchorPos}
      meta={resolvedMeta}
      archetypeId={state.archetypeId}
      loadout={state.loadout}
      ammoSpec={state.ammoSpec}
      tuning={state.tuning}
      railSlotCount={railSlotCount}
      moveGizmoEnabled={state.moveGizmoEnabled}
      gizmoMode={state.gizmoMode}
      selectedPart={state.selectedPart}
      importedTag={activeImportedTag}
      ghostOtherSegments={state.ghostOtherSegments}
      untaggedCount={untaggedCount}
      onClose={onClose}
      onUpdateLoadout={state.updateLoadout}
      onUpdateAmmoSpec={state.updateAmmoSpec}
      onUpdateTuning={state.updateTuning}
      onActuateMechanism={onActuateMechanism}
      onSelectPartGizmo={(pid, mode) => {
        state.selectIkAnchor(null);
        onClose();
        state.selectPartGizmo(pid, mode);
      }}
      onAssignImportedRole={state.assignImportedRole}
      onToggleGhostSegments={state.toggleGhostOtherSegments}
      onJumpNextUntagged={onJumpNextUntagged}
    />
  );
};

const ConnectedSpatialGizmoHud: React.FC<{
  groupRef: React.RefObject<THREE.Group | null>;
  selectedPart: MovablePartId;
}> = ({ groupRef, selectedPart }) => {
  const { gizmoMode, canUndo, setGizmoMode, undoPartOffset, resetPartOffsets, selectPart } =
    useArmoryStore(
      useShallow((s) => ({
        gizmoMode: s.gizmoMode,
        canUndo: s.undoStack.length > 0,
        setGizmoMode: s.setGizmoMode,
        undoPartOffset: s.undoPartOffset,
        resetPartOffsets: s.resetPartOffsets,
        selectPart: s.selectPart,
      }))
    );
  return (
    <SpatialGizmoHud
      groupRef={groupRef}
      gizmoMode={gizmoMode}
      canUndo={canUndo}
      onChangeMode={setGizmoMode}
      onUndo={undoPartOffset}
      onReset={() => resetPartOffsets(selectedPart)}
      onDone={() => selectPart(null)}
    />
  );
};

const ArmoryWorld: React.FC<InnerSceneProps> = ({
  ref,
  hoverDomRef,
  openMenuKeySignalRef,
  clearHoverSignalRef,
  aimDeltaSignalRef,
  onTelemetry,
  isSoftwareGl,
}) => {
  const {
    workspace,
    archetypeId,
    finish,
    pistolChassis,
    revolverChassis,
    smgChassis,
    rifleChassis,
    optic,
    opticRailSlot,
    zeroDistanceM,
    muzzle,
    underbarrel,
    magazine,
    gripStyle,
    gripRakeDeg,
    ammoSpec,
    adsMode,
    uploadedGlb,
    uploadedSegmentationMode,
    importedPartTags,
    selectedImportedSegmentId,
    ghostOtherSegments,
    customCadPart,
    selectedPart,
    selectedIkAnchor,
    moveGizmoEnabled,
    gizmoMode,
    uvInspectMode,
    xrayReceiver,
    showIkAnchors,
    showBvhBounds,
    bvhDepth,
    explodeMode,
  } = useArmoryStore(
    useShallow((s) => ({
      workspace: s.workspace,
      archetypeId: s.archetypeId,
      finish: s.loadout.finish,
      pistolChassis: s.loadout.pistolChassis,
      revolverChassis: s.loadout.revolverChassis,
      smgChassis: s.loadout.smgChassis,
      rifleChassis: s.loadout.rifleChassis,
      optic: s.loadout.optic,
      opticRailSlot: s.loadout.opticRailSlot,
      zeroDistanceM: s.loadout.zeroDistanceM,
      muzzle: s.loadout.muzzle,
      underbarrel: s.loadout.underbarrel,
      magazine: s.loadout.magazine,
      gripStyle: s.loadout.gripStyle,
      gripRakeDeg: s.loadout.gripRakeDeg,
      ammoSpec: s.ammoSpec,
      adsMode: s.adsMode,
      uploadedGlb: s.uploadedGlb,
      uploadedSegmentationMode: s.uploadedSegmentationMode,
      importedPartTags: s.importedPartTags,
      selectedImportedSegmentId: s.selectedImportedSegmentId,
      ghostOtherSegments: s.ghostOtherSegments,
      customCadPart: s.customCadPart,
      selectedPart: s.selectedPart,
      selectedIkAnchor: s.selectedIkAnchor,
      moveGizmoEnabled: s.moveGizmoEnabled,
      gizmoMode: s.gizmoMode,
      uvInspectMode: s.tuning.uvInspectMode,
      xrayReceiver: s.tuning.xrayReceiver,
      showIkAnchors: s.tuning.showIkAnchors,
      showBvhBounds: s.tuning.showBvhBounds,
      bvhDepth: s.tuning.bvhDepth,
      explodeMode: s.tuning.explodeMode,
    }))
  );

  const structuralLoadout: ModularLoadout = useMemo(
    () => ({
      finish,
      pistolChassis,
      revolverChassis,
      smgChassis,
      rifleChassis,
      optic,
      opticRailSlot,
      muzzle,
      underbarrel,
      magazine,
      gripStyle,
      gripRakeDeg,
    }),
    [
      finish,
      pistolChassis,
      revolverChassis,
      smgChassis,
      rifleChassis,
      optic,
      opticRailSlot,
      muzzle,
      underbarrel,
      magazine,
      gripStyle,
      gripRakeDeg,
    ]
  );

  const { camera, gl, invalidate } = useThree();
  const [partHovered, setPartHovered] = useState(false);
  const partHoveredRef = useRef(false);
  useCursor(partHovered);

  const orbitRef = useRef<OrbitControlsImpl | null>(null);
  const orbitDraggingRef = useRef(false);
  const weaponPivotRef = useRef<THREE.Group | null>(null);
  const rangeLaneRef = useRef<RangeLaneHandle | null>(null);
  const convergedLaserTargetRef = useRef<THREE.Vector3 | null>(null);
  const aimFreeLookRef = useRef<{ yaw: number; pitch: number }>({ yaw: 0, pitch: 0 });
  const lastWallTimeRef = useRef<number>(0);
  const droppedMagContainerRef = useRef<THREE.Group | null>(null);
  const muzzleFlashRef = useRef<THREE.Mesh | null>(null);
  const muzzleLightRef = useRef<THREE.PointLight | null>(null);
  const projLight0Ref = useRef<THREE.PointLight | null>(null);
  const projLight1Ref = useRef<THREE.PointLight | null>(null);
  const impactLightRef = useRef<THREE.PointLight | null>(null);
  const gizmoHudGroupRef = useRef<THREE.Group | null>(null);
  const ammoStageGroupRef = useRef<THREE.Group | null>(null);
  const hoveredPartKeyRef = useRef<string | null>(null);
  const selectedPartKeyRef = useRef<string | null>(null);
  const hoverAnchorRef = useRef<[number, number, number]>([0, 0, 0]);
  const draggingPartRef = useRef(false);
  const ikVisualRefs = useRef<Partial<Record<IkAnchorId, THREE.Group | null>>>({});

  const casingLod0Ref = useRef<THREE.InstancedMesh | null>(null);
  const casingLod1Ref = useRef<THREE.InstancedMesh | null>(null);
  const casingLod2Ref = useRef<THREE.InstancedMesh | null>(null);
  const projectileInstRef = useRef<THREE.InstancedMesh | null>(null);
  const impactShardInstRef = useRef<THREE.InstancedMesh | null>(null);

  const ammoLiveLodRef = useRef<THREE.LOD | null>(null);

  const [externalModel, setExternalModel] = useState<ParsedExternalModel | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenSpatialMenuState | null>(null);
  const openMenuRef = useRef<OpenSpatialMenuState | null>(null);
  useLayoutEffect(() => {
    openMenuRef.current = openMenu;
  }, [openMenu]);

  const helpers = useMemo(() => createSharedHelperGeometries(), []);
  useEffect(() => () => helpers.dispose(), [helpers]);

  const highlighter = useMemo(() => createPartHighlighter(), []);
  useEffect(() => () => highlighter.clearClones(), [highlighter]);

  useEffect(() => useArmoryStore.subscribe(() => invalidate()), [invalidate]);

  const activeRootsRef = useRef<(THREE.Object3D | null)[]>([null, null]);
  const syncHighlights = useCallback(() => {
    const s = useArmoryStore.getState();
    const gizmoSel = s.moveGizmoEnabled && s.selectedPart ? s.selectedPart : null;
    highlighter.apply(
      activeRootsRef.current,
      hoveredPartKeyRef.current,
      selectedPartKeyRef.current ?? gizmoSel
    );
    invalidate();
  }, [highlighter, invalidate]);
  const onTelemetryRef = useRef(onTelemetry);
  useLayoutEffect(() => {
    onTelemetryRef.current = onTelemetry;
  }, [onTelemetry]);

  const closeSpatialMenu = useCallback(() => {
    setOpenMenu(null);
    openMenuRef.current = null;
    selectedPartKeyRef.current = null;
    syncHighlights();
  }, [syncHighlights]);

  const clearHoverVisuals = useCallback(() => {
    hoveredPartKeyRef.current = null;
    if (partHoveredRef.current) {
      partHoveredRef.current = false;
      setPartHovered(false);
    }
    if (hoverDomRef?.current) {
      hoverDomRef.current.textContent = '';
    }
    syncHighlights();
  }, [hoverDomRef, syncHighlights]);

  useEffect(() => {
    openMenuKeySignalRef.current = closeSpatialMenu;
    clearHoverSignalRef.current = clearHoverVisuals;
    const onEsc = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && openMenuRef.current) closeSpatialMenu();
    };
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('keydown', onEsc);
      openMenuKeySignalRef.current = null;
      clearHoverSignalRef.current = null;
    };
  }, [closeSpatialMenu, clearHoverVisuals, openMenuKeySignalRef, clearHoverSignalRef]);

  useEffect(() => {
    closeSpatialMenu();
    clearHoverVisuals();
  }, [
    workspace,
    archetypeId,
    uploadedGlb,
    uploadedSegmentationMode,
    closeSpatialMenu,
    clearHoverVisuals,
  ]);

  const cfg = WEAPON_ARCHETYPES[archetypeId];
  const allJoints = useMemo(
    () => getAllArchetypeJoints(archetypeId, structuralLoadout),
    [archetypeId, structuralLoadout]
  );

  // Pre-resolve joint specs once per archetype/loadout change for zero-allocation transform mapping
  const resolvedJoints = useMemo(() => {
    type ArchetypeJoint = (typeof allJoints)[number];
    const byRole = new Map<string, ArchetypeJoint>();
    allJoints.forEach((j) => byRole.set(j.semanticRole, j));
    return {
      slide: byRole.get('slide_blowback'),
      chamber: byRole.get('chamber_breech'),
      mag: byRole.get('magazine_well'),
    };
  }, [allJoints]);

  const magCapacity = computeEffectiveMagCapacity(archetypeId, structuralLoadout);

  const mats = useMemo(() => createArmoryMaterials(finish ?? 'parkerized'), []);
  useEffect(() => () => mats.dispose(), [mats]);
  useEffect(() => {
    highlighter.clearClones();
    mats.applyFinishPreset(finish ?? 'parkerized');
    syncHighlights();
  }, [finish, mats, highlighter, syncHighlights]);

  const rigBuildKey = useMemo(
    () =>
      JSON.stringify({
        archetypeId,
        pistolChassis,
        revolverChassis,
        smgChassis,
        rifleChassis,
        optic,
        opticRailSlot,
        muzzle,
        underbarrel,
        magazine,
        gripStyle,
        gripRakeDeg,
        customCadPart,
      }),
    [
      archetypeId,
      pistolChassis,
      revolverChassis,
      smgChassis,
      rifleChassis,
      optic,
      opticRailSlot,
      muzzle,
      underbarrel,
      magazine,
      gripStyle,
      gripRakeDeg,
      customCadPart,
    ]
  );

  const rig: BuiltWeaponRig = useMemo(
    () => buildWeaponRig(archetypeId, useArmoryStore.getState().loadout, mats, customCadPart),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rigBuildKey, mats]
  );

  // Pre-cache movable part entries so useFrame never allocates Object.keys()
  const movablePartIds = useMemo(
    () => Object.keys(rig.movableParts) as MovablePartId[],
    [rig]
  );

  useEffect(() => {
    return () => {
      highlighter.clearClones();
      rig.dispose();
    };
  }, [rig, highlighter]);

  useEffect(() => {
    if (!uploadedGlb) {
      setExternalModel(null);
      return;
    }

    let cancelled = false;
    const loader = new GLTFLoader();
    const bufferCopy = uploadedGlb.buffer.slice(0);
    const payload = uploadedGlb.name.toLowerCase().endsWith('.gltf')
      ? new TextDecoder('utf-8').decode(bufferCopy)
      : bufferCopy;

    loader.parse(
      payload,
      '',
      (gltf) => {
        if (cancelled) {
          disposeObjectTree(gltf.scene);
          return;
        }
        const sceneRoot = gltf.scene;
        sceneRoot.updateMatrixWorld(true);

        const rawBox = new THREE.Box3().setFromObject(sceneRoot);
        const rawSize = new THREE.Vector3();
        const rawCenter = new THREE.Vector3();
        rawBox.getSize(rawSize);
        rawBox.getCenter(rawCenter);

        const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.0001);
        // Numeric SI weapon bounds gate (0.15 m – 1.60 m, no visual reference cube)
        const normScale = maxDim > 1.6 || maxDim < 0.15 ? 0.44 / maxDim : 1.0;

        const normWrapper = new THREE.Group();
        sceneRoot.scale.setScalar(normScale);
        sceneRoot.position.set(
          -rawCenter.x * normScale,
          -rawCenter.y * normScale + 0.02,
          -rawCenter.z * normScale
        );
        normWrapper.add(sceneRoot);
        normWrapper.updateMatrixWorld(true);

        const segmented = buildSegmentedUploadedScene(normWrapper, uploadedSegmentationMode);
        const sharedSegTextures = collectObject3DTextures(segmented.root);
        disposeObject3DResources(normWrapper, { skipTextures: sharedSegTextures });

        const segRoot = segmented.root;
        segRoot.name = `Uploaded_${uploadedGlb.name}`;
        segRoot.updateMatrixWorld(true);

        const initialTags: ImportedPartTagsMap = {};
        const segmentsById = new Map<string, THREE.Mesh>();
        const originalMaterials = new Map<string, THREE.Material | THREE.Material[]>();
        const matSet = new Set<THREE.Material>();

        segmented.segments.forEach(({ segmentId, mesh, defaultTag }) => {
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          segmentsById.set(segmentId, mesh);
          originalMaterials.set(segmentId, mesh.material);
          initialTags[segmentId] = defaultTag;

          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => matSet.add(m));
          } else if (mesh.material) {
            matSet.add(mesh.material);
          }

          const roleLabel =
            IMPORTED_ROLE_SPECS.find((r) => r.id === defaultTag.role)?.shortLabel ?? 'Untagged';
          const meta: InspectablePartMeta = {
            partKey: `Imported_${segmentId}`,
            displayName: defaultTag.customName || defaultTag.originalName,
            subtitle: defaultTag.role === 'untagged' ? 'Untagged' : `Role: ${roleLabel}`,
            mountKind: 'imported-segment',
            importedSegmentId: segmentId,
            triCount: defaultTag.triCount,
            anchorBias: 'top',
          };
          mesh.userData.inspectMeta = meta;
        });

        const globalBox = new THREE.Box3().setFromObject(segRoot);
        const globalCenter = new THREE.Vector3();
        const globalSize = new THREE.Vector3();
        globalBox.getCenter(globalCenter);
        globalBox.getSize(globalSize);

        const assemblyParts: ExplodableAssemblyPart[] = [];
        segmented.segments.forEach(({ mesh }, idx) => {
          const dir = mesh.position.clone().sub(globalCenter);
          if (dir.lengthSq() < 1e-6) {
            const ang = (idx / Math.max(1, segmented.segments.length)) * Math.PI * 2;
            dir.set(Math.cos(ang), 0.35, Math.sin(ang));
          }
          dir.normalize().multiplyScalar(0.16);
          assemblyParts.push({
            node: mesh,
            basePos: mesh.position.clone(),
            explodeOffset: dir,
          });
        });

        let isExternalDisposed = false;
        const dispose = () => {
          if (isExternalDisposed) return;
          isExternalDisposed = true;
          const ownedTextures = new Set<THREE.Texture>();
          matSet.forEach((m) => collectMaterialTextures(m, ownedTextures));
          disposeObject3DResources(segRoot, {
            skipMaterials: new Set([helpers.ghostSegmentMat]),
          });
          ownedTextures.forEach((tex) => tex.dispose());
          matSet.forEach((m) => m.dispose());
        };

        setExternalModel({
          root: segRoot,
          assemblyParts,
          materials: Array.from(matSet),
          segmentsById,
          originalMaterials,
          dispose,
        });
        const siGate = validateWeaponSiBounds(segRoot, 0.15, 1.6);
        const armoryStore = useArmoryStore.getState();
        armoryStore.initImportedTags(initialTags);
        armoryStore.setStatusMessage(`${uploadedGlb.name} · ${siGate.message}`);

        const span = Math.max(globalSize.x, globalSize.y, globalSize.z, 0.28) * 1.35;
        const nextCamPos = new THREE.Vector3(
          globalCenter.x - span * 0.86,
          globalCenter.y + span * 0.32,
          globalCenter.z + span * 0.72
        );
        if (isSoftwareGl && orbitRef.current) {
          camera.position.copy(nextCamPos);
          orbitRef.current.target.copy(globalCenter);
          orbitRef.current.update();
        } else {
          visualRef.current.camLerpPos = nextCamPos;
          visualRef.current.camLerpTarget = globalCenter.clone();
        }
        invalidate();
      },
      (err) => {
        if (!cancelled) {
          useArmoryStore
            .getState()
            .handleUploadError(
              `GLB parse failed: ${err instanceof Error ? err.message : 'Invalid glTF/GLB binary'}`
            );
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [uploadedGlb, uploadedSegmentationMode, camera, invalidate, isSoftwareGl, helpers.ghostSegmentMat]);

  useEffect(() => () => externalModel?.dispose(), [externalModel]);

  useEffect(() => {
    if (!externalModel) return;
    highlighter.clearClones();
    const isWire = uvInspectMode === 'wireframe';

    externalModel.segmentsById.forEach((mesh, segId) => {
      const tag = importedPartTags[segId];
      if (tag) {
        const roleSpec = IMPORTED_ROLE_SPECS.find((r) => r.id === tag.role);
        mesh.userData.inspectMeta = {
          partKey: `Imported_${segId}`,
          displayName: tag.customName || tag.originalName,
          subtitle: roleSpec ? `Role: ${roleSpec.shortLabel}` : `src: ${tag.originalName}`,
          mountKind: 'imported-segment',
          importedSegmentId: segId,
          triCount: tag.triCount,
          anchorBias: 'top',
        } satisfies InspectablePartMeta;
      }

      const origMat = externalModel.originalMaterials.get(segId);
      const shouldGhost =
        ghostOtherSegments &&
        Boolean(selectedImportedSegmentId) &&
        selectedImportedSegmentId !== segId;

      if (shouldGhost) {
        mesh.material = helpers.ghostSegmentMat;
      } else if (origMat) {
        mesh.material = origMat;
      }

      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => {
          if ('wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = isWire;
        });
      } else if (mesh.material && 'wireframe' in mesh.material) {
        (mesh.material as THREE.MeshStandardMaterial).wireframe = isWire;
      }
    });
    syncHighlights();
  }, [
    externalModel,
    importedPartTags,
    selectedImportedSegmentId,
    ghostOtherSegments,
    uvInspectMode,
    helpers.ghostSegmentMat,
    highlighter,
    syncHighlights,
  ]);

  const activeRoot = externalModel ? externalModel.root : rig.root;
  useLayoutEffect(() => {
    activeRootsRef.current[0] = workspace === 'ammo' ? null : activeRoot;
    activeRootsRef.current[1] = workspace === 'ammo' ? ammoStageGroupRef.current : null;
  }, [workspace, activeRoot]);
  const activeSourceLabel = externalModel
    ? uploadedGlb?.name ?? 'Uploaded GLB'
    : cfg.shortName;

  // Lazy BVH construction: only clone/non-index meshes when BVH wireframe or triangle-explode is active!
  const needsBvh =
    workspace === 'uv' || showBvhBounds || explodeMode !== 'assembly';
  const bvh = useMemo(
    () => (needsBvh ? buildTriangleBvh(activeRoot, 6) : null),
    [activeRoot, needsBvh]
  );

  useEffect(() => {
    const setBvhStats = useArmoryStore.getState().setBvhStats;
    if (bvh) {
      setBvhStats({
        totalTriangles: bvh.totalTriangles,
        totalClusters: bvh.totalClusters,
        maxDepth: bvh.maxDepth,
        sourceLabel: activeSourceLabel,
      });
    } else {
      setBvhStats({
        totalTriangles: countObjectTriangles(activeRoot),
        totalClusters: 0,
        maxDepth: 6,
        sourceLabel: activeSourceLabel,
      });
    }
    visualRef.current.lastAppliedExplode = -1;
    return () => {
      bvh?.dispose();
    };
  }, [bvh, activeRoot, activeSourceLabel]);

  const ammoLods = useMemo(
    () => buildAmmoLodSet(archetypeId, ammoSpec.radialSides, ammoSpec),
    [archetypeId, ammoSpec]
  );
  useEffect(() => {
    useArmoryStore.getState().setLodTriCounts(ammoLods.triCounts);
    return () => ammoLods.dispose();
  }, [ammoLods]);

  const ammoChain = useMemo(
    () => buildAmmoLodChain(archetypeId, ammoSpec.radialSides, ammoSpec),
    [archetypeId, ammoSpec]
  );
  useEffect(() => () => ammoChain.dispose(), [ammoChain]);

  const ammoBillboardRes = useMemo(
    () => createAmmoBillboardResources(ammoSpec.payload),
    [ammoSpec.payload]
  );
  useEffect(() => () => ammoBillboardRes.dispose(), [ammoBillboardRes]);

  useEffect(() => {
    const isWire = uvInspectMode === 'wireframe';
    ammoBillboardRes.material.wireframe = isWire;
    ammoBillboardRes.material.emissive.setHex(isWire ? 0xcbd5e1 : 0x000000);
    ammoBillboardRes.material.emissiveIntensity = isWire ? 0.85 : 0.0;
    ammoBillboardRes.material.needsUpdate = true;
    helpers.pedestalMat.wireframe = isWire;
    helpers.pedestalMat.emissive.setHex(isWire ? 0x64748b : 0x000000);
    helpers.pedestalMat.emissiveIntensity = isWire ? 0.65 : 0.0;
    helpers.pedestalMat.needsUpdate = true;
    helpers.ammoBaseMat.wireframe = isWire;
    helpers.ammoBaseMat.emissive.setHex(isWire ? 0x475569 : 0x000000);
    helpers.ammoBaseMat.emissiveIntensity = isWire ? 0.55 : 0.0;
    helpers.ammoBaseMat.needsUpdate = true;
  }, [uvInspectMode, ammoBillboardRes, helpers]);

  useEffect(() => {
    highlighter.clearClones();
    mats.applyUvInspectMode(
      uvInspectMode,
      rig.root,
      xrayReceiver,
      rig.receiverShellMeshes
    );
    syncHighlights();
  }, [uvInspectMode, xrayReceiver, rig, mats, highlighter, syncHighlights]);

  const simRef = useRef<FixedArmorySimState>(
    createInitialSimState(archetypeId, structuralLoadout, 0x2026cafe, MAX_PROJECTILES)
  );
  const visualRef = useRef<VisualRigState>(createInitialVisualRigState());

  const softInvTimerRef = useRef<number | null>(null);

  // Dispose any remaining dropped magazines & pending software-GL timer on unmount
  useEffect(() => {
    return () => {
      if (softInvTimerRef.current !== null) {
        window.clearTimeout(softInvTimerRef.current);
        softInvTimerRef.current = null;
      }
      visualRef.current.droppedMags.forEach((dm) => disposeGroupGeometries(dm.mesh));
    };
  }, []);

  const pushImmediateTelemetry = useCallback(() => {
    const sim = simRef.current;
    const vis = visualRef.current;
    onTelemetryRef.current({
      magAmmo: sim.magAmmo,
      magCapacity: sim.magCapacity,
      chambered: sim.chambered,
      needsPump: sim.needsPump,
      slideMm: Number((sim.joints.slide_blowback.pos * 1000).toFixed(1)),
      hammerDeg: Number(THREE.MathUtils.radToDeg(sim.joints.hammer.pos).toFixed(1)),
      triggerDeg: Number(THREE.MathUtils.radToDeg(sim.joints.trigger.pos).toFixed(1)),
      magMm: Number((sim.joints.magazine_well.pos * 1000).toFixed(1)),
      breechDeg: Number(THREE.MathUtils.radToDeg(sim.joints.chamber_breech.pos).toFixed(1)),
      activeCasings: vis.activeCasingCount,
      lod0Casings: vis.lod0Count,
      lod1Casings: vis.lod1Count,
      lod2Casings: vis.lod2Count,
      totalFired: sim.totalFired,
      reloadState: sim.reloadState,
    });
  }, []);

  const computeFramedCamera = (view: CameraPresetView) => {
    if (view === 'ammo') {
      const h = Math.max(0.03, ammoChain.totalHeightM);
      const stepSpacing = Math.max(0.068, ammoChain.maxRadiusM * 4.4);
      const plinthOuter = Math.max(0.022, ammoChain.maxRadiusM * 1.48) * 1.12;
      const rowWidth = Math.max(0.28, (ammoChain.steps.length - 1) * stepSpacing + plinthOuter * 3.4);
      return {
        pos: new THREE.Vector3(0, h * 1.4 + 0.145, Math.max(0.58, rowWidth * 1.14, h * 2.8)),
        target: new THREE.Vector3(0, h * 0.45 - 0.01, -stepSpacing * 0.32),
      };
    }
    if (view === 'grip') {
      return {
        pos: new THREE.Vector3(-0.24, -0.075, -0.14),
        target: new THREE.Vector3(0, -0.058, -0.048),
      };
    }
    if (view === 'ads') {
      const eye = rig.adsEyeAnchor;
      if (eye) {
        eye.updateWorldMatrix(true, false);
        const pos = new THREE.Vector3();
        eye.getWorldPosition(pos);
        return { pos, target: new THREE.Vector3(pos.x, pos.y, pos.z + 2.0) };
      }
      return {
        pos: new THREE.Vector3(0, 0.052, -0.18),
        target: new THREE.Vector3(0, 0.052, 2.0),
      };
    }
    const isMac = archetypeId === 'smg' && smgChassis === 'mac-ingram';
    const isSnub =
      (archetypeId === 'revolver' && revolverChassis === 'snub-nose') ||
      (archetypeId === 'pistol' && pistolChassis === 'subcompact-snub');
    const [span, cz, cy] =
      isSnub
        ? [0.4, 0.015, -0.01]
        : archetypeId === 'pistol' || archetypeId === 'revolver'
          ? [0.48, 0.045, -0.008]
          : isMac
            ? [0.56, 0.03, 0.008]
            : archetypeId === 'smg'
              ? [0.76, 0.07, 0.008]
              : archetypeId === 'rotary-gl'
                ? [0.88, 0.1, 0.035]
                : archetypeId === 'shotgun'
                  ? [1.08, 0.16, 0.012]
                  : archetypeId === 'bolt-rifle'
                    ? [1.28, 0.21, 0.015]
                    : [1.24, 0.05, 0.012];
    const target = new THREE.Vector3(0, cy, cz);
    if (view === 'right') return { pos: new THREE.Vector3(-span * 1.18, cy + 0.02, cz), target };
    if (view === 'left') return { pos: new THREE.Vector3(span * 1.18, cy + 0.02, cz), target };
    if (view === 'top') return { pos: new THREE.Vector3(-0.01, span * 1.22, cz), target };
    return { pos: new THREE.Vector3(-span * 0.88, cy + span * 0.26, cz + span * 0.68), target };
  };

  useEffect(() => {
    aimDeltaSignalRef.current = (dx: number, dy: number) => {
      if (!useArmoryStore.getState().adsMode) return;
      aimFreeLookRef.current.yaw = THREE.MathUtils.clamp(
        aimFreeLookRef.current.yaw - dx * 0.00065,
        -0.14,
        0.14
      );
      aimFreeLookRef.current.pitch = THREE.MathUtils.clamp(
        aimFreeLookRef.current.pitch - dy * 0.00055,
        -0.09,
        0.09
      );
      invalidate();
    };
    return () => {
      aimDeltaSignalRef.current = null;
    };
  }, [aimDeltaSignalRef, invalidate]);

  useEffect(() => {
    aimFreeLookRef.current = { yaw: 0, pitch: 0 };
    invalidate();
  }, [zeroDistanceM, optic, archetypeId, invalidate]);

  useEffect(() => {
    visualRef.current.droppedMags.forEach((dm) => disposeGroupGeometries(dm.mesh));
    if (droppedMagContainerRef.current) {
      droppedMagContainerRef.current.clear();
    }
    simRef.current = createInitialSimState(
      archetypeId,
      useArmoryStore.getState().loadout,
      0x2026cafe,
      MAX_PROJECTILES
    );
    const nextVis = createInitialVisualRigState();
    if (workspace !== 'ammo' && !uploadedGlb) {
      const framed = computeFramedCamera('iso');
      if (isSoftwareGl && orbitRef.current) {
        camera.position.copy(framed.pos);
        orbitRef.current.target.copy(framed.target);
        orbitRef.current.update();
      } else {
        nextVis.camLerpPos = framed.pos;
        nextVis.camLerpTarget = framed.target;
      }
    }
    visualRef.current = nextVis;

    [
      casingLod0Ref.current,
      casingLod1Ref.current,
      casingLod2Ref.current,
      projectileInstRef.current,
      impactShardInstRef.current,
    ].forEach((inst) => {
      if (inst) inst.count = 0;
    });
    pushImmediateTelemetry();
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archetypeId]);

  useEffect(() => {
    const sim = simRef.current;
    sim.magCapacity = magCapacity;
    sim.magAmmo = magCapacity;
    sim.chambered = true;
    sim.needsPump = false;
    if (sim.isRotary) {
      sim.chamberCount = magCapacity;
      sim.cylinderIndex = 0;
      sim.cylinderAngle = 0;
      sim.cylinderTargetAngle = 0;
      sim.cylinderAngVel = 0;
      sim.chamberLoaded = Array.from({ length: magCapacity }, () => true);
    }
    pushImmediateTelemetry();
  }, [magCapacity, pushImmediateTelemetry]);

  // Seed instanceColor buffers once on mount / LOD rebuild so USE_COLOR is compiled into shaders immediately
  useEffect(() => {
    if (projectileInstRef.current) {
      projectileInstRef.current.setColorAt(0, _hoverBright);
      if (projectileInstRef.current.instanceColor) {
        projectileInstRef.current.instanceColor.needsUpdate = true;
      }
      projectileInstRef.current.count = 0;
    }
    if (impactShardInstRef.current) {
      impactShardInstRef.current.setColorAt(0, _hoverBright);
      if (impactShardInstRef.current.instanceColor) {
        impactShardInstRef.current.instanceColor.needsUpdate = true;
      }
      impactShardInstRef.current.count = 0;
    }
    [casingLod0Ref.current, casingLod1Ref.current, casingLod2Ref.current].forEach((inst) => {
      if (inst) inst.count = 0;
    });
  }, [ammoLods]);

  const prevWorkspaceRef = useRef<WorkspaceMode>(workspace);
  useEffect(() => {
    const prev = prevWorkspaceRef.current;
    prevWorkspaceRef.current = workspace;
    if (workspace === 'ammo' && prev !== 'ammo') {
      const framed = computeFramedCamera('ammo');
      if (isSoftwareGl && orbitRef.current) {
        camera.position.copy(framed.pos);
        orbitRef.current.target.copy(framed.target);
        orbitRef.current.update();
      } else {
        visualRef.current.camLerpPos = framed.pos;
        visualRef.current.camLerpTarget = framed.target;
      }
      invalidate();
    } else if (workspace !== 'ammo' && prev === 'ammo') {
      const framed = computeFramedCamera('iso');
      if (isSoftwareGl && orbitRef.current) {
        camera.position.copy(framed.pos);
        orbitRef.current.target.copy(framed.target);
        orbitRef.current.update();
      } else {
        visualRef.current.camLerpPos = framed.pos;
        visualRef.current.camLerpTarget = framed.target;
      }
      invalidate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace]);

  const getActiveSightNode = () => {
    const s = useArmoryStore.getState();
    const isMag = s.loadout.optic === 'zoom-scope' || s.loadout.optic === 'thermal-ir';
    return isMag
      ? rig.scopeCameraAnchor ?? rig.adsEyeAnchor
      : rig.adsEyeAnchor ?? rig.scopeCameraAnchor;
  };

  /**
   * Aligns `weaponPivotRef` in YXZ order so the active sight's optical axis intersects the selected
   * range target bullseye (`50m / 100m / 150m / 200m / 500m`), plus optional free-aim delta in ADS.
   * Keeps canonical `(0, 0, 0)` orientation during CAD gizmo editing, IK editing, or exploded view.
   */
  const syncWeaponSightAlignment = (dtSec: number | null) => {
    const pivot = weaponPivotRef.current;
    if (!pivot) return;
    pivot.rotation.order = 'YXZ';

    const s = useArmoryStore.getState();
    const shouldAlignRange =
      !externalModel &&
      s.workspace === 'workbench' &&
      s.tuning.explodeAmount < 0.001 &&
      !s.moveGizmoEnabled &&
      !s.tuning.showIkAnchors;

    let targetYaw = 0;
    let targetPitch = 0;

    if (shouldAlignRange) {
      const activeZero = s.loadout.zeroDistanceM ?? getDefaultZeroForOptic(s.loadout.optic);
      const bull = getZeroTargetBullseye(activeZero);
      const sightNode = getActiveSightNode();

      // Measure sight local offset relative to weaponPivotRef at canonical zero rotation
      let sx = 0;
      let sy = 0.045;
      let sz = -0.14;
      if (sightNode) {
        const savedRx = pivot.rotation.x;
        const savedRy = pivot.rotation.y;
        pivot.rotation.set(0, 0, 0);
        pivot.updateMatrixWorld(true);
        sightNode.getWorldPosition(_sightPos);
        sx = _sightPos.x;
        sy = _sightPos.y;
        sz = _sightPos.z;
        pivot.rotation.x = savedRx;
        pivot.rotation.y = savedRy;
      }

      const dx0 = bull[0] - sx;
      const dz0 = bull[2] - sz;
      const yaw0 = Math.atan2(dx0, dz0);
      const horiz0 = Math.hypot(dx0, dz0);
      const pitch0 = -Math.atan2(bull[1] - sy, horiz0);

      // 1-step exact lever-arm refinement for sight height sy / eye-relief sz
      const rotEyeY = sy * Math.cos(pitch0) - sz * Math.sin(pitch0);
      const rotEyeZ = sy * Math.sin(pitch0) + sz * Math.cos(pitch0);
      const rotEyeX = sx * Math.cos(yaw0) + rotEyeZ * Math.sin(yaw0);
      const rotEyeZWorld = -sx * Math.sin(yaw0) + rotEyeZ * Math.cos(yaw0);
      const dx1 = bull[0] - rotEyeX;
      const dz1 = bull[2] - rotEyeZWorld;

      targetYaw = Math.atan2(dx1, dz1) + (s.adsMode ? aimFreeLookRef.current.yaw : 0);
      targetPitch =
        -Math.atan2(bull[1] - rotEyeY, Math.hypot(dx1, dz1)) +
        (s.adsMode ? aimFreeLookRef.current.pitch : 0);
    }

    if (dtSec === null || isSoftwareGl) {
      pivot.rotation.y = targetYaw;
      pivot.rotation.x = targetPitch;
    } else {
      pivot.rotation.y = THREE.MathUtils.damp(pivot.rotation.y, targetYaw, 16, dtSec);
      pivot.rotation.x = THREE.MathUtils.damp(pivot.rotation.x, targetPitch, 16, dtSec);
    }
    pivot.updateMatrixWorld(true);
  };

  const prevAdsRef = useRef(false);
  useEffect(() => {
    const wasAds = prevAdsRef.current;
    prevAdsRef.current = adsMode;
    if (adsMode && !wasAds) {
      aimFreeLookRef.current = { yaw: 0, pitch: 0 };
      closeSpatialMenu();
      clearHoverVisuals();
      visualRef.current.camLerpPos = null;
      visualRef.current.camLerpTarget = null;
      syncWeaponSightAlignment(null);
      const eyeNode = rig.adsEyeAnchor ?? rig.scopeCameraAnchor;
      if (eyeNode) {
        eyeNode.getWorldPosition(_adsPos);
        eyeNode.getWorldQuaternion(_adsQuat);
        _adsFwd.set(0, 0, 1).applyQuaternion(_adsQuat).normalize();
        camera.position.copy(_adsPos);
        _adsLook.copy(_adsPos).addScaledVector(_adsFwd, 100.0);
        camera.lookAt(_adsLook);
      }
      invalidate();
    } else if (!adsMode && wasAds) {
      aimFreeLookRef.current = { yaw: 0, pitch: 0 };
      const framed = computeFramedCamera(workspace === 'ammo' ? 'ammo' : 'iso');
      if (isSoftwareGl && orbitRef.current) {
        camera.position.copy(framed.pos);
        orbitRef.current.target.copy(framed.target);
        orbitRef.current.update();
      } else {
        visualRef.current.camLerpPos = framed.pos;
        visualRef.current.camLerpTarget = framed.target;
      }
      invalidate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adsMode]);

  useEffect(() => {
    syncHighlights();
    invalidate();
  }, [archetypeId, structuralLoadout, workspace, selectedPart, moveGizmoEnabled, syncHighlights, invalidate]);

  useEffect(() => {
    if (moveGizmoEnabled && openMenu) {
      const pid = openMenu.meta.movablePartId;
      closeSpatialMenu();
      if (pid && !selectedPart) {
        useArmoryStore.getState().selectPart(pid);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moveGizmoEnabled]);

  /**
   * Computes exact 3D ballistic zero solution from the active sight anchor, `Socket_Muzzle`,
   * and `Socket_LaserEmitter`, updating `convergedLaserTargetRef` and returning the calibrated launch ray.
   */
  const computeCalibratedShotOrigin = (): ShotSpawnOrigin => {
    weaponPivotRef.current?.updateMatrixWorld(true);
    rig.ikNodes.Socket_Muzzle.updateWorldMatrix(true, false);
    rig.ikNodes.Socket_Muzzle.getWorldPosition(_worldPos);
    rig.ikNodes.Socket_Muzzle.getWorldQuaternion(_muzzleQuat);
    _muzzleFwd.set(0, 0, 1).applyQuaternion(_muzzleQuat).normalize();

    const s = useArmoryStore.getState();
    const sightNode = getActiveSightNode();
    if (!sightNode) {
      return {
        muzzlePos: [_worldPos.x, _worldPos.y, _worldPos.z],
        muzzleDir: [_muzzleFwd.x, _muzzleFwd.y, _muzzleFwd.z],
      };
    }

    sightNode.updateWorldMatrix(true, false);
    sightNode.getWorldPosition(_sightPos);
    sightNode.getWorldQuaternion(_sightQuat);
    _sightFwd.set(0, 0, 1).applyQuaternion(_sightQuat).normalize();
    _sightUp.set(0, 1, 0).applyQuaternion(_sightQuat).normalize();
    _sightRight.set(1, 0, 0).applyQuaternion(_sightQuat).normalize();

    const laserNode = rig.laserEmitterNode;
    if (laserNode) {
      laserNode.updateWorldMatrix(true, false);
      laserNode.getWorldPosition(_laserOriginPos);
    } else {
      _laserOriginPos.copy(_worldPos);
    }

    const activeZero: SightZeroPresetM =
      s.loadout.zeroDistanceM ?? getDefaultZeroForOptic(s.loadout.optic);
    const bull = getZeroTargetBullseye(activeZero);
    const rayDist =
      _sightFwd.z > 0.25 ? Math.max(1, (bull[2] - _sightPos.z) / _sightFwd.z) : activeZero;
    const barrelSpec = computeWeaponBarrelBallistics(s.archetypeId, s.loadout);

    const sol = solveBallisticZero({
      sightPos: [_sightPos.x, _sightPos.y, _sightPos.z],
      sightForward: [_sightFwd.x, _sightFwd.y, _sightFwd.z],
      sightUp: [_sightUp.x, _sightUp.y, _sightUp.z],
      sightRight: [_sightRight.x, _sightRight.y, _sightRight.z],
      muzzlePos: [_worldPos.x, _worldPos.y, _worldPos.z],
      laserPos: [_laserOriginPos.x, _laserOriginPos.y, _laserOriginPos.z],
      muzzleSpeedMps: barrelSpec.muzzleSpeedMps,
      zeroDistanceM: rayDist,
      elevationMoa: s.loadout.zeroElevationMoa ?? 0,
      windageMoa: s.loadout.zeroWindageMoa ?? 0,
    });

    if (!convergedLaserTargetRef.current) {
      convergedLaserTargetRef.current = new THREE.Vector3();
    }
    convergedLaserTargetRef.current.set(sol.poaWorld[0], sol.poaWorld[1], sol.poaWorld[2]);

    return {
      muzzlePos: [_worldPos.x, _worldPos.y, _worldPos.z],
      muzzleDir: sol.muzzleDir,
    };
  };

  const spawnEjectedCasing = (customWorldOrigin?: THREE.Vector3, isCylinderSlipOut = false) => {
    const vis = visualRef.current;
    const rng = vis.cosmeticRng;
    const idx = vis.casingWriteIdx;
    vis.casingWriteIdx = (vis.casingWriteIdx + 1) % MAX_CASINGS;
    const c = vis.casings[idx];

    if (customWorldOrigin) {
      _worldPos.copy(customWorldOrigin);
    } else {
      rig.ikNodes.Socket_Eject.updateWorldMatrix(true, false);
      rig.ikNodes.Socket_Eject.getWorldPosition(_worldPos);
    }
    c.active = true;
    c.resting = false;
    c.bounces = 0;
    c.px = _worldPos.x;
    c.py = _worldPos.y;
    c.pz = _worldPos.z;

    if (isCylinderSlipOut) {
      c.vx = 0.28 + rng() * 0.26;
      c.vy = 0.12 + rng() * 0.22;
      c.vz = -1.35 - rng() * 0.48;
    } else if (archetypeId === 'rpg') {
      c.vx = (rng() - 0.5) * 0.6;
      c.vy = 0.4 + rng() * 0.4;
      c.vz = -2.8 - rng() * 1.1;
    } else {
      c.vx = -(1.45 + rng() * 0.85);
      c.vy = 1.1 + rng() * 0.65;
      c.vz = -0.35 + (rng() - 0.5) * 0.55;
    }
    c.rx = rng() * Math.PI;
    c.ry = rng() * Math.PI;
    c.rz = rng() * Math.PI;
    c.avx = (rng() - 0.5) * (isCylinderSlipOut ? 14 : 28);
    c.avy = (rng() - 0.5) * (isCylinderSlipOut ? 12 : 24);
    c.avz = (isCylinderSlipOut ? 6 : 16) + rng() * 14;
  };

  const spawnDroppedMagazine = () => {
    if (!droppedMagContainerRef.current || !rig.magNode) return;
    const vis = visualRef.current;
    const rng = vis.cosmeticRng;
    const droppedMesh = rig.buildDroppedMagMesh();
    rig.magNode.updateWorldMatrix(true, false);
    rig.magNode.getWorldPosition(_worldPos);
    droppedMesh.position.copy(_worldPos);
    droppedMagContainerRef.current.add(droppedMesh);
    vis.droppedMags.push({
      mesh: droppedMesh,
      pos: _worldPos.clone(),
      vel: new THREE.Vector3((rng() - 0.5) * 0.15, -0.7, -0.15),
      rot: new THREE.Euler(0.17, 0, 0),
      angVel: new THREE.Vector3(3.2, (rng() - 0.5) * 4, (rng() - 0.5) * 5),
      life: 5.5,
    });
  };

  const spawnMaterialImpactShards = (hit: ProjectileSweepHit) => {
    const vis = visualRef.current;
    const rng = vis.cosmeticRng;
    const isIncendiary = hit.ammoType === 'incendiary';
    const count = isIncendiary ? 22 : hit.material === 'steel' ? 18 : 14;
    const distScale = Math.min(3.4, Math.max(1.0, Math.hypot(hit.point[0], hit.point[2]) * 0.024));

    const nx = hit.normal[0] || 0;
    const ny = hit.normal[1] || 0.25;
    const nz = hit.normal[2] || -1;

    for (let k = 0; k < count; k++) {
      const s = vis.shards[vis.shardWriteIdx];
      vis.shardWriteIdx = (vis.shardWriteIdx + 1) % MAX_IMPACT_SHARDS;
      s.active = true;
      s.age = 0;
      s.px = hit.point[0] + nx * 0.02;
      s.py = hit.point[1] + ny * 0.02;
      s.pz = hit.point[2] + nz * 0.02;

      const speed =
        hit.material === 'steel'
          ? 4.5 + rng() * 8.5
          : hit.material === 'wood'
            ? 2.6 + rng() * 5.2
            : 3.0 + rng() * 5.8;

      s.vx = (nx * 0.65 + (rng() - 0.5) * 1.35) * speed;
      s.vy = (Math.abs(ny) * 0.45 + 0.35 + rng() * 0.95) * speed;
      s.vz = (nz * 0.75 + (rng() - 0.5) * 1.15) * speed;

      s.rx = rng() * Math.PI;
      s.ry = rng() * Math.PI;
      s.rz = rng() * Math.PI;
      s.avx = (rng() - 0.5) * 26;
      s.avy = (rng() - 0.5) * 26;
      s.avz = (rng() - 0.5) * 26;

      if (isIncendiary && k % 2 === 0) {
        s.cr = 2.2;
        s.cg = 0.95 + rng() * 0.45;
        s.cb = 0.18;
        s.sx = 0.014 * distScale;
        s.sy = 0.014 * distScale;
        s.sz = 0.028 * distScale;
        s.maxLife = 0.48 + rng() * 0.38;
        s.gravityScale = 0.35;
      } else if (hit.material === 'steel') {
        s.cr = 2.0;
        s.cg = 1.55 + rng() * 0.4;
        s.cb = 0.65;
        s.sx = 0.008 * distScale;
        s.sy = 0.008 * distScale;
        s.sz = 0.036 * distScale;
        s.maxLife = 0.24 + rng() * 0.24;
        s.gravityScale = 0.85;
      } else if (hit.material === 'wood') {
        s.cr = 0.88;
        s.cg = 0.56 + rng() * 0.14;
        s.cb = 0.26;
        s.sx = 0.01 * distScale;
        s.sy = 0.014 * distScale;
        s.sz = 0.044 * distScale;
        s.maxLife = 0.45 + rng() * 0.32;
        s.gravityScale = 1.0;
      } else {
        // concrete spall + brief mineral spark
        const spark = k < 3;
        s.cr = spark ? 1.7 : 0.76;
        s.cg = spark ? 1.25 : 0.76;
        s.cb = spark ? 0.55 : 0.8;
        s.sx = (spark ? 0.008 : 0.016) * distScale;
        s.sy = (spark ? 0.008 : 0.016) * distScale;
        s.sz = (spark ? 0.028 : 0.022) * distScale;
        s.maxLife = spark ? 0.22 : 0.42 + rng() * 0.28;
        s.gravityScale = 1.05;
      }
    }

    if (hit.material === 'steel' || isIncendiary) {
      vis.impactFlashTimer = isIncendiary ? 0.16 : 0.085;
      vis.impactFlashPos.set(hit.point[0], hit.point[1], hit.point[2] - 0.18);
      vis.impactFlashColor.setHex(isIncendiary ? 0xff7b1c : 0xfef08a);
    }
  };

  const dispatchSimEvents = (events: SimStepEvents, timeScale: number) => {
    if (events.shotsFired > 0) {
      audioSynth.playFire(archetypeId, timeScale);
      const kickScale = useArmoryStore.getState().loadout.muzzle === 'suppressor' ? 0.7 : 1.0;
      visualRef.current.recoilZ = Math.max(visualRef.current.recoilZ - 0.012 * kickScale, -0.028);
      visualRef.current.recoilPitch = Math.max(visualRef.current.recoilPitch - 0.042 * kickScale, -0.095);
    }
    if (events.dryFireClicks > 0) {
      audioSynth.playDryClick();
    }
    if (events.chamberRoundsLoaded > 0) {
      audioSynth.playCasingTink(0.58);
    }
    if (events.reloadsCompleted > 0) {
      audioSynth.playMagAction(true);
    }
    if (events.rotaryEjectBurst) {
      rig.root.updateMatrixWorld(true);
      const carts = rig.chamberCartridges;
      for (let i = 0; i < carts.length; i++) {
        if (carts[i].visible) {
          carts[i].getWorldPosition(_worldPos);
          spawnEjectedCasing(_worldPos, true);
          carts[i].visible = false;
          carts[i].position.z = 0;
        }
      }
      audioSynth.playMagAction(false);
    } else {
      for (let i = 0; i < events.casingsToEject; i++) {
        spawnEjectedCasing();
      }
    }
    for (let i = 0; i < events.droppedMagsToSpawn; i++) {
      spawnDroppedMagazine();
    }
    for (let i = 0; i < events.impacts.length; i++) {
      const hit = events.impacts[i];
      spawnMaterialImpactShards(hit);
      audioSynth.playMaterialImpact(
        hit.material,
        hit.targetDistM || Math.max(5, Math.abs(hit.point[2])),
        hit.bullseye,
        hit.ammoType ?? 'tracer'
      );
      if (hit.kind === 'target') {
        rangeLaneRef.current?.notifyTargetHit(
          hit.bullseye ? `${hit.targetLabel} · Bullseye` : hit.targetLabel
        );
      }
    }
  };

  const fireOnce = () => {
    if (externalModel) return;
    const store = useArmoryStore.getState();
    const sim = simRef.current;
    syncWeaponSightAlignment(null);
    const fired = triggerSimFire(
      sim,
      store.tuning,
      computeCalibratedShotOrigin(),
      undefined,
      store.loadout
    );
    if (fired) {
      audioSynth.playFire(archetypeId, store.tuning.timeScale);
      const kickScale = store.loadout.muzzle === 'suppressor' ? 0.7 : 1.0;
      visualRef.current.recoilZ = Math.max(visualRef.current.recoilZ - 0.012 * kickScale, -0.028);
      visualRef.current.recoilPitch = Math.max(visualRef.current.recoilPitch - 0.042 * kickScale, -0.095);
    } else if (sim.reloadState === 'ready') {
      audioSynth.playDryClick();
    }
    pushImmediateTelemetry();
    invalidate();
  };

  const rackAction = () => {
    if (externalModel) return;
    const sim = simRef.current;
    if (sim.reloadState !== 'ready') return;
    const ev = createEmptySimEvents();
    triggerSimRack(sim, ev);
    if (ev.racksTriggered > 0) {
      audioSynth.playMechanicalRack(archetypeId === 'shotgun' || archetypeId === 'bolt-rifle');
    }
    for (let i = 0; i < ev.casingsToEject; i++) {
      spawnEjectedCasing();
    }
    pushImmediateTelemetry();
    invalidate();
  };

  const reloadAction = () => {
    if (externalModel) return;
    const sim = simRef.current;
    if (triggerSimReload(sim)) {
      if (muzzleFlashRef.current) muzzleFlashRef.current.visible = false;
      if (sim.isRotary) audioSynth.playMechanicalRack(false);
      else audioSynth.playMagAction(false);
      pushImmediateTelemetry();
      invalidate();
    }
  };

  const stepFrame30Fps = () => {
    if (externalModel) return;
    const store = useArmoryStore.getState();
    syncWeaponSightAlignment(null);
    const events = stepSimFrame30Fps(
      simRef.current,
      store.tuning,
      store.loadout,
      computeCalibratedShotOrigin()
    );
    dispatchSimEvents(events, store.tuning.timeScale);
    rangeLaneRef.current?.syncTargets(simRef.current.targets);
    pushImmediateTelemetry();
    invalidate();
  };

  const focusImportedSegmentImpl = useCallback(
    (segmentId: string) => {
      if (!externalModel) return;
      const segMesh = externalModel.segmentsById.get(segmentId);
      if (!segMesh) return;
      segMesh.updateWorldMatrix(true, false);
      const anchorPos = computeStablePartAnchor(segMesh);

      const meta = segMesh.userData.inspectMeta as InspectablePartMeta | undefined;
      if (meta) {
        selectedPartKeyRef.current = meta.partKey;
        syncHighlights();
        setOpenMenu({ meta, anchorPos });
      }

      const radius = Math.max(_boxSize.x, _boxSize.y, _boxSize.z, 0.08);
      const nextPos = new THREE.Vector3(
        _boxCenter.x + radius * 1.9 + 0.14,
        _boxCenter.y + radius * 0.75 + 0.06,
        _boxCenter.z + radius * 1.65 + 0.14
      );
      if (isSoftwareGl && orbitRef.current) {
        camera.position.copy(nextPos);
        orbitRef.current.target.copy(_boxCenter);
        orbitRef.current.update();
      } else {
        visualRef.current.camLerpTarget = _boxCenter.clone();
        visualRef.current.camLerpPos = nextPos;
      }
      useArmoryStore.getState().setSelectedImportedSegmentId(segmentId);
      invalidate();
    },
    [externalModel, syncHighlights, isSoftwareGl, camera, invalidate]
  );

  useImperativeHandle(ref, () => ({
    fireOnce,
    setFullAuto: (active: boolean) => {
      simRef.current.fullAutoHeld = active;
      if (active) fireOnce();
      else invalidate();
    },
    rackAction,
    reloadAction,
    stepFrame30Fps,
    triggerSlowMoInspect: () => fireOnce(),
    clearCasings: () => {
      const vis = visualRef.current;
      vis.casings.forEach((c) => {
        c.active = false;
      });
      vis.activeCasingCount = 0;
      vis.lod0Count = vis.lod1Count = vis.lod2Count = 0;
      [casingLod0Ref.current, casingLod1Ref.current, casingLod2Ref.current].forEach((inst) => {
        if (inst) inst.count = 0;
      });
      pushImmediateTelemetry();
      invalidate();
    },
    resetCamera: (view) => {
      const framed = computeFramedCamera(view);
      if (isSoftwareGl && orbitRef.current) {
        camera.position.copy(framed.pos);
        orbitRef.current.target.copy(framed.target);
        orbitRef.current.update();
      } else {
        visualRef.current.camLerpPos = framed.pos;
        visualRef.current.camLerpTarget = framed.target;
      }
      invalidate();
    },
    resetIkOffsets: () => {
      cfg.anchors.forEach((a) => {
        rig.ikNodes[a.id]?.position.set(...a.defaultLocalPos);
      });
      invalidate();
    },
    getIkWorldOffsets: () => {
      const res = {} as Record<IkAnchorId, [number, number, number]>;
      cfg.anchors.forEach((a) => {
        const p = rig.ikNodes[a.id]?.position;
        res[a.id] = p
          ? [Number(p.x.toFixed(4)), Number(p.y.toFixed(4)), Number(p.z.toFixed(4))]
          : a.defaultLocalPos;
      });
      return res;
    },
    focusImportedSegment: focusImportedSegmentImpl,
  }));

  // Unified imperative simulation step loop (fixed-step deterministic solver + transient store read; zero React setState)
  useFrame((state, rawDt) => {
    const sim = simRef.current;
    const vis = visualRef.current;
    const store = useArmoryStore.getState();
    const t = store.tuning;
    const nowSec = performance.now() * 0.001;
    const wallDelta =
      lastWallTimeRef.current > 0 ? nowSec - lastWallTimeRef.current : rawDt;
    lastWallTimeRef.current = nowSec;
    const clampedDt = Math.min(Math.max(wallDelta, 0.001), 0.22);
    const cosmeticDt = t.simPaused ? 0 : clampedDt * t.timeScale;

    mats.redDotShader.uniforms.uTime.value = state.clock.elapsedTime;
    mats.holoShader.uniforms.uTime.value = state.clock.elapsedTime;
    mats.thermalIrShader.uniforms.uTime.value = state.clock.elapsedTime;

    syncWeaponSightAlignment(clampedDt);

    if (store.adsMode && !externalModel && store.workspace !== 'ammo') {
      const eyeNode = rig.adsEyeAnchor ?? rig.scopeCameraAnchor;
      if (eyeNode) {
        eyeNode.getWorldPosition(_adsPos);
        eyeNode.getWorldQuaternion(_adsQuat);
        _adsFwd.set(0, 0, 1).applyQuaternion(_adsQuat).normalize();
        if (isSoftwareGl) {
          camera.position.copy(_adsPos);
        } else {
          easing.damp3(camera.position, _adsPos, 0.06, clampedDt);
        }
        _adsLook.copy(_adsPos).addScaledVector(_adsFwd, 100.0);
        camera.lookAt(_adsLook);
        if (orbitRef.current) {
          orbitRef.current.target.copy(_adsLook);
        }
      }
    } else if (vis.camLerpPos && vis.camLerpTarget && orbitRef.current) {
      easing.damp3(camera.position, vis.camLerpPos, 0.1, clampedDt);
      easing.damp3(orbitRef.current.target, vis.camLerpTarget, 0.1, clampedDt);
      orbitRef.current.update();
      if (
        camera.position.distanceTo(vis.camLerpPos) < 0.003 &&
        orbitRef.current.target.distanceTo(vis.camLerpTarget) < 0.003
      ) {
        vis.camLerpPos = null;
        vis.camLerpTarget = null;
      }
    }

    easing.damp(vis, 'explodeCurrent', t.explodeAmount, 0.075, clampedDt);
    if (Math.abs(vis.explodeCurrent - t.explodeAmount) < 0.0004) {
      vis.explodeCurrent = t.explodeAmount;
    }

    easing.damp(vis, 'recoilZ', 0, 0.085, clampedDt);
    easing.damp(vis, 'recoilPitch', 0, 0.095, clampedDt);
    if (Math.abs(vis.recoilZ) < 1e-5) vis.recoilZ = 0;
    if (Math.abs(vis.recoilPitch) < 1e-5) vis.recoilPitch = 0;
    if (weaponPivotRef.current) {
      const adsScale = store.adsMode ? 0.35 : 1.0;
      weaponPivotRef.current.position.z = vis.recoilZ * adsScale;
      weaponPivotRef.current.rotation.x = vis.recoilPitch * adsScale;
    }

    const pOffsets = store.partOffsets;
    const pScales = store.partScales;
    const activeDragPartId = draggingPartRef.current ? store.selectedPart : null;

    if (t.explodeMode === 'assembly' || !bvh) {
      if (vis.lastAppliedMode !== 'assembly' && bvh) {
        bvh.restoreOriginal();
        vis.lastAppliedMode = 'assembly';
        vis.lastAppliedExplode = -1;
      }
      applyCanonicalRigTransforms(
        rig,
        externalModel,
        movablePartIds,
        pOffsets,
        pScales,
        activeDragPartId,
        vis.explodeCurrent
      );
    } else {
      applyCanonicalRigTransforms(
        rig,
        externalModel,
        movablePartIds,
        pOffsets,
        pScales,
        activeDragPartId,
        0
      );
      if (
        Math.abs(vis.explodeCurrent - vis.lastAppliedExplode) > 0.0005 ||
        vis.lastAppliedMode !== t.explodeMode
      ) {
        bvh.applyExplode(vis.explodeCurrent, t.explodeMode);
        vis.lastAppliedExplode = vis.explodeCurrent;
        vis.lastAppliedMode = t.explodeMode;
      }
    }

    let anySpringMoving = false;
    let anyTargetMoving = false;

    if (!externalModel) {
      const shotOrigin = computeCalibratedShotOrigin();
      const events = advanceFixedSimulation(
        sim,
        clampedDt,
        t,
        store.loadout,
        shotOrigin
      );

      dispatchSimEvents(events, t.timeScale);

      rangeLaneRef.current?.syncTargets(sim.targets);
      for (let i = 0; i < sim.targets.length; i++) {
        const tgt = sim.targets[i];
        if (
          Math.abs(tgt.kickAngle) > 0.0008 ||
          Math.abs(tgt.angVel) > 0.0008 ||
          tgt.hitFlash > 0
        ) {
          anyTargetMoving = true;
          break;
        }
      }

      if (sim.muzzleFlashTimer > 0) {
        rig.ikNodes.Socket_Muzzle.getWorldPosition(_worldPos);
        if (muzzleFlashRef.current) {
          muzzleFlashRef.current.visible = true;
          muzzleFlashRef.current.position.copy(_worldPos);
          const s =
            (store.loadout.muzzle === 'suppressor' ? 0.35 : 0.7) + vis.cosmeticRng() * 0.45;
          muzzleFlashRef.current.scale.set(s, s, s * 1.4);
        }
        if (muzzleLightRef.current) {
          muzzleLightRef.current.position.copy(_worldPos);
          muzzleLightRef.current.intensity = store.loadout.muzzle === 'suppressor' ? 1.1 : 3.2;
        }
      } else {
        if (muzzleFlashRef.current) muzzleFlashRef.current.visible = false;
        if (muzzleLightRef.current) muzzleLightRef.current.intensity = 0;
      }

      // Sync rotary chamber cartridges & ejector star directly from deterministic sim state
      if (sim.isRotary && rig.chamberCartridges.length > 0) {
        const carts = rig.chamberCartridges;
        if (sim.reloadState === 'ejecting') {
          if (rig.extractorNode) rig.extractorNode.position.z = sim.extractorOffsetZ * 0.72;
          for (let c = 0; c < carts.length; c++) {
            if (carts[c].visible) carts[c].position.z = sim.extractorOffsetZ;
          }
        } else if (sim.reloadState === 'loading') {
          if (rig.extractorNode) rig.extractorNode.position.z = 0;
          const insertTravel = archetypeId === 'rotary-gl' ? 0.105 : 0.048;
          const ease = 1 - Math.pow(1 - Math.min(1, sim.revRoundProgress), 2.2);
          for (let c = 0; c < carts.length; c++) {
            if (c < sim.revLoadIdx) {
              carts[c].visible = true;
              carts[c].position.z = 0;
              if (carts[c].userData.bulletTip) {
                (carts[c].userData.bulletTip as THREE.Object3D).visible = true;
              }
            } else if (c === sim.revLoadIdx) {
              carts[c].visible = true;
              carts[c].position.z = -insertTravel * (1 - ease);
              if (carts[c].userData.bulletTip) {
                (carts[c].userData.bulletTip as THREE.Object3D).visible = true;
              }
            } else {
              carts[c].visible = false;
              carts[c].position.z = 0;
            }
          }
        } else {
          if (rig.extractorNode) rig.extractorNode.position.z = 0;
          for (let c = 0; c < carts.length; c++) {
            carts[c].visible = true;
            carts[c].position.z = 0;
            if (carts[c].userData.bulletTip) {
              (carts[c].userData.bulletTip as THREE.Object3D).visible = Boolean(
                sim.chamberLoaded[c]
              );
            }
          }
        }
      }

      if (archetypeId === 'rpg' && rig.magNode) {
        rig.magNode.visible = sim.chambered || sim.reloadState === 'inserting';
      }

      const { slide: slideSpec, chamber: chamberSpec, mag: magSpec } = resolvedJoints;
      const jSlide = sim.joints.slide_blowback;
      const jPump = sim.joints.pump_action;
      const jHammer = sim.joints.hammer;
      const jTrigger = sim.joints.trigger;
      const jTrigBar = sim.joints.trigger_bar;
      const jSear = sim.joints.sear;
      const jChamber = sim.joints.chamber_breech;
      const jMag = sim.joints.magazine_well;

      if (rig.slideNode && activeDragPartId !== 'Slide_Blowback') {
        if (slideSpec && slideSpec.jointType === 'revolute') {
          rig.slideNode.rotation.z = jSlide.pos;
        } else {
          rig.slideNode.position.z += jSlide.pos;
          if (archetypeId === 'bolt-rifle') {
            rig.slideNode.rotation.z = -Math.min(1.05, (Math.abs(jSlide.pos) / 0.022) * 1.05);
          } else {
            rig.slideNode.rotation.z = 0;
          }
        }
      }
      if (rig.recoilSpringNode && slideSpec && slideSpec.jointType === 'prismatic') {
        const travelRatio = Math.max(0, Math.min(1, jSlide.pos / slideSpec.limits.min));
        rig.recoilSpringNode.scale.z = Math.max(0.32, 1.0 - travelRatio * 0.58);
      }
      if (rig.pumpNode && activeDragPartId !== 'Pump_Action') {
        rig.pumpNode.position.z += jPump.pos;
      }
      if (rig.hammerNode) rig.hammerNode.rotation.x = -jHammer.pos;
      if (rig.triggerNode) rig.triggerNode.rotation.x = jTrigger.pos;
      if (rig.triggerBarNode && rig.basePositions.Trigger_TransferBar) {
        const trigShift = pOffsets.Trigger_Revolute;
        rig.triggerBarNode.position.set(
          rig.basePositions.Trigger_TransferBar.x + (trigShift ? trigShift[0] : 0),
          rig.basePositions.Trigger_TransferBar.y + (trigShift ? trigShift[1] : 0),
          rig.basePositions.Trigger_TransferBar.z +
            (trigShift ? trigShift[2] : 0) +
            Math.max(-0.0072, jTrigBar.pos - jTrigger.pos * 0.0045)
        );
      }
      if (rig.searNode) {
        rig.searNode.rotation.x = Math.max(-0.34, jSear.pos - jTrigger.pos * 0.28);
      }
      if (rig.chamberNode && chamberSpec) {
        if (chamberSpec.jointType === 'prismatic') {
          if (activeDragPartId !== 'Chamber_Breech') {
            rig.chamberNode.position.z += jChamber.pos;
          }
          rig.chamberNode.rotation.x = 0;
          rig.chamberNode.rotation.z = 0;
        } else if (chamberSpec.axis[0] === 2) {
          rig.chamberNode.rotation.z = jChamber.pos;
        } else {
          rig.chamberNode.rotation.x = -jChamber.pos;
        }
      }
      if (rig.magNode && magSpec && activeDragPartId !== 'Magazine_Well') {
        if (magSpec.axis[0] === 2) rig.magNode.position.z += jMag.pos;
        else rig.magNode.position.y += jMag.pos;
      }

      if (
        isJointSpringMoving(jSlide) ||
        isJointSpringMoving(jPump) ||
        isJointSpringMoving(jHammer) ||
        isJointSpringMoving(jTrigger) ||
        isJointSpringMoving(jTrigBar) ||
        isJointSpringMoving(jSear) ||
        isJointSpringMoving(jChamber) ||
        isJointSpringMoving(jMag)
      ) {
        anySpringMoving = true;
      }
      if (
        sim.isRotary &&
        (Math.abs(sim.cylinderAngVel) > 0.001 ||
          Math.abs(sim.cylinderAngle - sim.cylinderTargetAngle) > 0.0005)
      ) {
        anySpringMoving = true;
      }

      // Sync IK anchor visual billboards inside the single useFrame (zero extra useFrame hooks)
      if (t.showIkAnchors) {
        for (let i = 0; i < cfg.anchors.length; i++) {
          const aid = cfg.anchors[i].id;
          const visDot = ikVisualRefs.current[aid];
          const node = rig.ikNodes[aid];
          if (visDot && node) {
            node.getWorldPosition(visDot.position);
            visDot.quaternion.copy(camera.quaternion);
          }
        }
      }
    }

    const activeGizmoPid = store.selectedPart;
    if (
      activeGizmoPid &&
      rig.movableParts[activeGizmoPid] &&
      gizmoHudGroupRef.current &&
      !externalModel &&
      store.workspace !== 'ammo'
    ) {
      const partObj = rig.movableParts[activeGizmoPid]!;
      const base = rig.basePositions[activeGizmoPid];
      const nextX = store.gizmoMode === 'scale' ? partObj.scale.x : base ? partObj.position.x - base.x : 0;
      const nextY = store.gizmoMode === 'scale' ? partObj.scale.y : base ? partObj.position.y - base.y : 0;
      const nextZ = store.gizmoMode === 'scale' ? partObj.scale.z : base ? partObj.position.z - base.z : 0;
      const gizmoKey = `${activeGizmoPid}:${store.gizmoMode}`;
      const transformChanged =
        gizmoKey !== vis.lastGizmoKey ||
        Math.abs(nextX - vis.lastGizmoX) > 1e-5 ||
        Math.abs(nextY - vis.lastGizmoY) > 1e-5 ||
        Math.abs(nextZ - vis.lastGizmoZ) > 1e-5 ||
        draggingPartRef.current ||
        anySpringMoving ||
        Math.abs(vis.explodeCurrent - t.explodeAmount) > 0.0005;

      if (transformChanged) {
        _tmpBox3.setFromObject(partObj);
        _tmpBox3.getCenter(_boxCenter);
        gizmoHudGroupRef.current.position.set(_boxCenter.x, _tmpBox3.max.y + 0.068, _boxCenter.z);
      }
      const camDist = camera.position.distanceTo(gizmoHudGroupRef.current.position);
      if (transformChanged || Math.abs(camDist - vis.lastGizmoCamDist) > 0.002) {
        vis.lastGizmoKey = gizmoKey;
        vis.lastGizmoX = nextX;
        vis.lastGizmoY = nextY;
        vis.lastGizmoZ = nextZ;
        vis.lastGizmoCamDist = camDist;
        setGizmoLiveReadout(activeGizmoPid, store.gizmoMode, nextX, nextY, nextZ, camDist);
      }
    } else {
      vis.lastGizmoKey = '';
    }

    for (let i = vis.droppedMags.length - 1; i >= 0; i--) {
      const dm = vis.droppedMags[i];
      if (cosmeticDt > 0) {
        dm.life -= cosmeticDt;
        dm.vel.y -= 9.81 * cosmeticDt;
        dm.pos.addScaledVector(dm.vel, cosmeticDt);
        dm.rot.x += dm.angVel.x * cosmeticDt;
        dm.rot.y += dm.angVel.y * cosmeticDt;
        dm.rot.z += dm.angVel.z * cosmeticDt;

        const floorLimit = FLOOR_Y + 0.025;
        if (dm.pos.y < floorLimit) {
          dm.pos.y = floorLimit;
          if (Math.abs(dm.vel.y) > 0.3) audioSynth.playMagAction(false);
          dm.vel.y = Math.abs(dm.vel.y) * 0.28;
          dm.vel.x *= 0.72;
          dm.vel.z *= 0.72;
          dm.angVel.multiplyScalar(0.6);
        }
        dm.mesh.position.copy(dm.pos);
        dm.mesh.rotation.copy(dm.rot);
      }

      if (dm.life <= 0) {
        droppedMagContainerRef.current?.remove(dm.mesh);
        disposeGroupGeometries(dm.mesh);
        vis.droppedMags.splice(i, 1);
      }
    }

    // Compact InstancedMesh LOD packing: write ONLY 0..lN-1 active matrices and set inst.count = lN!
    const inst0 = casingLod0Ref.current;
    const inst1 = casingLod1Ref.current;
    const inst2 = casingLod2Ref.current;
    _camPos.copy(camera.position);
    const camMoved = _camPos.distanceToSquared(_prevCamPos) > 1e-4;
    if (camMoved) _prevCamPos.copy(_camPos);

    let activeCount = 0;
    let l0 = 0;
    let l1 = 0;
    let l2 = 0;
    let anyDynamicCasing = false;

    if (inst0 && inst1 && inst2) {
      for (let i = 0; i < MAX_CASINGS; i++) {
        const c = vis.casings[i];
        if (!c.active) continue;
        activeCount++;

        if (!c.resting && cosmeticDt > 0) {
          anyDynamicCasing = true;
          c.vy -= 9.81 * cosmeticDt;
          c.px += c.vx * cosmeticDt;
          c.py += c.vy * cosmeticDt;
          c.pz += c.vz * cosmeticDt;
          c.rx += c.avx * cosmeticDt;
          c.ry += c.avy * cosmeticDt;
          c.rz += c.avz * cosmeticDt;

          const floorY = FLOOR_Y + 0.008;
          if (c.py <= floorY) {
            c.py = floorY;
            if (c.bounces < 2 && Math.abs(c.vy) > 0.45) {
              audioSynth.playCasingTink(Math.min(1, Math.abs(c.vy) / 2.2));
            }
            c.bounces++;
            c.vy = Math.abs(c.vy) * 0.44;
            c.vx *= 0.68;
            c.vz *= 0.68;
            c.avx *= 0.65;
            c.avy *= 0.65;
            c.avz *= 0.65;

            if (c.bounces > 5 && Math.abs(c.vy) < 0.08) {
              c.resting = true;
              c.rx = Math.PI / 2;
              c.vx = c.vy = c.vz = 0;
            }
          }
        }

        _pos.set(c.px, c.py, c.pz);
        _euler.set(c.rx, c.ry, c.rz);
        _quat.setFromEuler(_euler);
        _mat4.compose(_pos, _quat, _scale);

        const dist = _pos.distanceTo(_camPos);
        if (dist < 0.85) {
          inst0.setMatrixAt(l0++, _mat4);
        } else if (dist < 1.8) {
          inst1.setMatrixAt(l1++, _mat4);
        } else {
          inst2.setMatrixAt(l2++, _mat4);
        }
      }

      const countsChanged =
        l0 !== vis.lod0Count || l1 !== vis.lod1Count || l2 !== vis.lod2Count;
      inst0.count = l0;
      inst1.count = l1;
      inst2.count = l2;

      if (anyDynamicCasing || countsChanged || (activeCount > 0 && camMoved)) {
        if (l0 > 0) inst0.instanceMatrix.needsUpdate = true;
        if (l1 > 0) inst1.instanceMatrix.needsUpdate = true;
        if (l2 > 0) inst2.instanceMatrix.needsUpdate = true;
      }
    }

    // Bore-filling emissive bolts: tail at p.pos, nose at p.pos + velDir * boltLengthM
    let pCount = 0;
    const projInst = projectileInstRef.current;
    let lightSlot = 0;
    if (projLight0Ref.current) projLight0Ref.current.intensity = 0;
    if (projLight1Ref.current) projLight1Ref.current.intensity = 0;

    if (projInst) {
      for (let i = 0; i < sim.projectiles.length; i++) {
        const p = sim.projectiles[i];
        if (!p.active) continue;
        _pos.set(p.pos[0], p.pos[1], p.pos[2]);
        _velDir.set(p.vel[0], p.vel[1], p.vel[2]);
        if (_velDir.lengthSq() > 1e-8) _velDir.normalize();
        else _velDir.set(0, 0, 1);
        _quat.setFromUnitVectors(_unitZ, _velDir);

        // Exact inner barrel bore radius near gun; subtle angular legibility floor downrange
        const camDist = _pos.distanceTo(_camPos);
        const rVis =
          camDist < 6.0
            ? p.boreRadiusM
            : Math.max(p.boreRadiusM, Math.min(0.042, camDist * 0.00042));
        _boltScale.set(rVis, rVis, p.boltLengthM);
        _mat4.compose(_pos, _quat, _boltScale);
        projInst.setMatrixAt(pCount, _mat4);

        const lum = Math.max(0.05, p.luminosity);
        const ammo: AmmoVariantId = p.ammoType ?? 'tracer';
        if (ammo === 'tracer') {
          _projColor.setRGB(1.85 * lum, 1.85 * lum, 1.92 * lum);
        } else if (ammo === 'incendiary') {
          _projColor.setRGB(2.15 * lum, 0.88 * lum, 0.18 * lum);
        } else {
          _projColor.setRGB(1.22 * lum, 0.86 * lum, 0.42 * lum);
        }
        projInst.setColorAt(pCount, _projColor);

        if (lightSlot < 2) {
          const pLight = lightSlot === 0 ? projLight0Ref.current : projLight1Ref.current;
          if (pLight) {
            pLight.position.copy(_pos).addScaledVector(_velDir, p.boltLengthM * 0.5);
            pLight.color.setHex(
              ammo === 'tracer' ? 0xffffff : ammo === 'incendiary' ? 0xff7b1c : 0xfbbf24
            );
            pLight.intensity =
              lum * (ammo === 'tracer' ? 3.2 : ammo === 'incendiary' ? 3.6 : 1.15);
          }
          lightSlot++;
        }

        pCount++;
      }
      projInst.count = pCount;
      if (pCount > 0 || vis.prevProjCount > 0) {
        projInst.instanceMatrix.needsUpdate = true;
        if (projInst.instanceColor) projInst.instanceColor.needsUpdate = true;
      }
      vis.prevProjCount = pCount;
    }

    // Material-reactive flat-shaded impact shards (steel sparks, wood splinters, concrete spall, incendiary embers)
    let sCount = 0;
    const shardInst = impactShardInstRef.current;
    const shardDt = clampedDt * (t.simPaused ? 0 : t.timeScale);
    if (shardInst) {
      for (let i = 0; i < MAX_IMPACT_SHARDS; i++) {
        const s = vis.shards[i];
        if (!s.active) continue;
        if (shardDt > 0) {
          s.age += shardDt;
          if (s.age >= s.maxLife) {
            s.active = false;
            continue;
          }
          s.vy -= 9.81 * s.gravityScale * shardDt;
          s.px += s.vx * shardDt;
          s.py += s.vy * shardDt;
          s.pz += s.vz * shardDt;
          s.rx += s.avx * shardDt;
          s.ry += s.avy * shardDt;
          s.rz += s.avz * shardDt;
          if (s.py < FLOOR_Y + 0.01) {
            s.py = FLOOR_Y + 0.01;
            s.vy = Math.abs(s.vy) * 0.35;
            s.vx *= 0.7;
            s.vz *= 0.7;
          }
        }
        const fade = Math.max(0.05, 1 - s.age / Math.max(0.05, s.maxLife));
        _pos.set(s.px, s.py, s.pz);
        _euler.set(s.rx, s.ry, s.rz);
        _quat.setFromEuler(_euler);
        _boltScale.set(s.sx * fade, s.sy * fade, s.sz * (0.4 + 0.6 * fade));
        _mat4.compose(_pos, _quat, _boltScale);
        shardInst.setMatrixAt(sCount, _mat4);
        _shardColor.setRGB(s.cr * fade, s.cg * fade, s.cb * fade);
        shardInst.setColorAt(sCount, _shardColor);
        sCount++;
      }
      shardInst.count = sCount;
      if (sCount > 0 || vis.prevShardCount > 0) {
        shardInst.instanceMatrix.needsUpdate = true;
        if (shardInst.instanceColor) shardInst.instanceColor.needsUpdate = true;
      }
      vis.prevShardCount = sCount;
    }

    if (vis.impactFlashTimer > 0) {
      if (!t.simPaused) {
        vis.impactFlashTimer = Math.max(0, vis.impactFlashTimer - clampedDt);
      }
      if (impactLightRef.current) {
        impactLightRef.current.position.copy(vis.impactFlashPos);
        impactLightRef.current.color.copy(vis.impactFlashColor);
        impactLightRef.current.intensity = vis.impactFlashTimer * 28.0;
      }
    } else if (impactLightRef.current) {
      impactLightRef.current.intensity = 0;
    }

    vis.activeCasingCount = activeCount;
    vis.lod0Count = l0;
    vis.lod1Count = l1;
    vis.lod2Count = l2;

    vis.telemetryAccum += clampedDt;
    if (vis.telemetryAccum >= 0.055) {
      vis.telemetryAccum = 0;
      pushImmediateTelemetry();
    }

    if (workspace === 'ammo' && ammoLiveLodRef.current) {
      ammoLiveLodRef.current.update(camera);
    }

    if (isSoftwareGl && !t.simPaused) {
      const autoActive = sim.fullAutoHeld && sim.magAmmo > 0 && sim.chambered;
      const explodeMoving = Math.abs(vis.explodeCurrent - t.explodeAmount) > 0.0005;
      const modalOpen = typeof document !== 'undefined' && Boolean(document.querySelector('dialog[open]'));
      if (
        !modalOpen &&
        (autoActive ||
          sim.reloadState !== 'ready' ||
          sim.muzzleFlashTimer > 0 ||
          sim.pendingEject ||
          anySpringMoving ||
          anyTargetMoving ||
          pCount > 0 ||
          sCount > 0 ||
          vis.impactFlashTimer > 0 ||
          anyDynamicCasing ||
          vis.droppedMags.length > 0 ||
          vis.camLerpPos !== null ||
          Math.abs(vis.recoilZ) > 0.0002 ||
          Math.abs(vis.recoilPitch) > 0.0005 ||
          explodeMoving)
      ) {
        scheduleAfterSoftwareDraw(gl, softInvTimerRef, invalidate);
      }
    }
  });

  const isAmmoStage = workspace === 'ammo';

  const uvOverride =
    uvInspectMode === 'uv-mask'
      ? mats.uvMaskMat
      : uvInspectMode === 'uv-checker'
        ? mats.uvCheckerMat
        : null;
  const casingMat =
    uvOverride ??
    (isAmmoStage
      ? ammoSpec.payload === 'hull-12ga'
        ? mats.shotgunHullRed
        : ammoSpec.payload === 'warhead-85mm' || ammoSpec.payload === 'grenade-40mm'
          ? mats.darkGunmetal
          : mats.brass
      : archetypeId === 'shotgun'
        ? mats.shotgunHullRed
        : archetypeId === 'rotary-gl'
          ? mats.darkGunmetal
          : mats.brass);
  const projMat =
    uvOverride ??
    (isAmmoStage
      ? ammoSpec.payload === 'warhead-85mm'
        ? mats.warheadOlive
        : ammoSpec.payload === 'grenade-40mm'
          ? mats.smokeCanisterAmber
          : ammoSpec.payload === 'hull-12ga'
            ? mats.darkGunmetal
            : mats.copperTip
      : archetypeId === 'rpg'
        ? mats.warheadOlive
        : archetypeId === 'rotary-gl'
          ? mats.smokeCanisterAmber
          : archetypeId === 'shotgun'
            ? mats.darkGunmetal
            : mats.copperTip);

  const selectedIkObj =
    !isAmmoStage && !externalModel && selectedIkAnchor ? rig.ikNodes[selectedIkAnchor] : null;
  const selectedPartObj =
    !isAmmoStage && !externalModel && !selectedIkObj && moveGizmoEnabled && selectedPart
      ? rig.movableParts[selectedPart] ?? null
      : null;
  const clampedBvhDepth = bvh ? Math.min(bvhDepth, bvh.maxDepth) : 1;
  const bvhWireGeo = bvh ? (bvh.wireframeByDepth.get(clampedBvhDepth) ?? null) : null;

  const actuatePartByMeta = (meta: InspectablePartMeta) => {
    const pid = meta.movablePartId;
    const sim = simRef.current;
    if (pid === 'Trigger_Revolute') return fireOnce();
    if (pid === 'Slide_Blowback' || pid === 'Pump_Action') return rackAction();
    if (pid === 'Chamber_Breech') {
      if (archetypeId === 'pistol') rackAction();
      else {
        sim.breechLatchedOpen = !sim.breechLatchedOpen;
        audioSynth.playMechanicalRack(false);
        invalidate();
      }
      return;
    }
    if (pid === 'Magazine_Well' || meta.mountKind === 'magazine') return reloadAction();
    if (meta.partKey.includes('Hammer')) fireOnce();
    else rackAction();
  };

  const handleUniversalPointerOver = (e: ThreeEvent<PointerEvent>) => {
    if (orbitDraggingRef.current || draggingPartRef.current) return;
    if (isSpatialUiPointerActive()) {
      if (hoveredPartKeyRef.current) clearHoverVisuals();
      return;
    }
    const hit = resolveInspectableHit(e.object, externalModel ? null : rig, externalModel);
    if (!hit) return;
    e.stopPropagation();

    if (!partHoveredRef.current) {
      partHoveredRef.current = true;
      setPartHovered(true);
    }

    if (hoveredPartKeyRef.current !== hit.meta.partKey) {
      hoveredPartKeyRef.current = hit.meta.partKey;
      syncHighlights();
      hoverAnchorRef.current = computeStablePartAnchor(
        hit.targetNode,
        e.point,
        hit.meta.anchorBias
      );

      if (hoverDomRef?.current) {
        hoverDomRef.current.textContent = `${hit.meta.displayName} · ${hit.meta.subtitle}`;
      }
    }
  };

  const handleUniversalPointerOut = (e: ThreeEvent<PointerEvent>) => {
    for (let i = 0; i < e.intersections.length; i++) {
      const nextHit = resolveInspectableHit(
        e.intersections[i].object,
        externalModel ? null : rig,
        externalModel
      );
      if (nextHit) return;
    }
    clearHoverVisuals();
  };

  const handleUniversalClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 6) return;
    if (isSpatialUiPointerActive()) return;
    const hit = resolveInspectableHit(e.object, externalModel ? null : rig, externalModel);
    if (!hit) return;
    e.stopPropagation();

    if (openMenuRef.current?.meta.partKey === hit.meta.partKey) {
      closeSpatialMenu();
      return;
    }

    const anchorPos = computeStablePartAnchor(hit.targetNode, e.point, hit.meta.anchorBias);

    hoverAnchorRef.current = anchorPos;
    selectedPartKeyRef.current = hit.meta.partKey;
    syncHighlights();

    setOpenMenu({ meta: hit.meta, anchorPos });

    const s = useArmoryStore.getState();
    if (hit.meta.importedSegmentId) {
      s.setSelectedImportedSegmentId(hit.meta.importedSegmentId);
    } else if (s.moveGizmoEnabled && hit.meta.movablePartId) {
      s.selectIkAnchor(null);
      s.selectPart(hit.meta.movablePartId);
    }
  };

  const handleJumpNextUntagged = useCallback(() => {
    const s = useArmoryStore.getState();
    const ordered = Object.values(s.importedPartTags);
    if (ordered.length === 0) return;
    const curIdx = s.selectedImportedSegmentId
      ? ordered.findIndex((t) => t.segmentId === s.selectedImportedSegmentId)
      : -1;
    for (let step = 1; step <= ordered.length; step++) {
      const cand = ordered[(curIdx + step) % ordered.length];
      if (cand.role === 'untagged') {
        focusImportedSegmentImpl(cand.segmentId);
        return;
      }
    }
  }, [focusImportedSegmentImpl]);

  const ammoRunwayBundle = useMemo(() => {
    const root = new THREE.Group();
    const ownedGeos: THREE.BufferGeometry[] = [];
    const steps = ammoChain.steps;
    const stepCount = steps.length;
    const stepSpacingX = Math.max(0.068, ammoChain.maxRadiusM * 4.4);
    const plinthRTop = Math.max(0.022, ammoChain.maxRadiusM * 1.48);
    const plinthRBot = plinthRTop * 1.12;
    const liveRowZ = -Math.max(0.088, stepSpacingX * 1.25);

    const rowWidth = Math.max(0.28, (stepCount - 1) * stepSpacingX + plinthRBot * 3.4);
    const rowDepth = Math.abs(liveRowZ) + plinthRBot * 3.8;
    const baseGeo = new THREE.BoxGeometry(rowWidth, 0.012, rowDepth);
    ownedGeos.push(baseGeo);
    const baseMesh = new THREE.Mesh(baseGeo, helpers.ammoBaseMat);
    baseMesh.position.set(0, -0.01, liveRowZ * 0.5);
    baseMesh.receiveShadow = true;
    root.add(baseMesh);

    const payloadTitle = AMMO_PAYLOAD_NAMES[ammoSpec.payload];
    const billboardDisplayMat = uvOverride ?? ammoBillboardRes.material;

    const liveLod = new THREE.LOD();
    liveLod.position.set(0, 0.004, 0);

    // Explicit descending `for`-loop across every LOD step (20-gon -> 16 -> 12 -> 8 -> 6 -> 4 -> 3 -> 2-gon billboard)
    for (let i = 0; i < stepCount; i++) {
      const step = steps[i];
      const xPos = (i - (stepCount - 1) * 0.5) * stepSpacingX;
      const stepGroup = new THREE.Group();
      stepGroup.position.set(xPos, 0, 0);

      const plinthSides = step.isBillboard ? 4 : Math.max(3, step.sides);
      const plinthGeo = new THREE.CylinderGeometry(plinthRTop, plinthRBot, 0.008, plinthSides);
      if (step.isBillboard) {
        plinthGeo.rotateY(Math.PI * 0.25);
      }
      ownedGeos.push(plinthGeo);
      const plinthMesh = new THREE.Mesh(plinthGeo, helpers.pedestalMat);
      plinthMesh.receiveShadow = true;
      stepGroup.add(plinthMesh);

      const buildSpecimenNode = (): THREE.Object3D => {
        if (step.isBillboard && step.billboardGeo) {
          const bbMesh = new THREE.Mesh(step.billboardGeo, billboardDisplayMat);
          bbMesh.castShadow = !isSoftwareGl;
          return bbMesh;
        }
        const upright = new THREE.Group();
        upright.rotation.set(-Math.PI / 2, 0, 0);
        if (step.casingGeo) {
          const cMesh = new THREE.Mesh(step.casingGeo, casingMat);
          cMesh.position.set(0, 0, ammoChain.uprightCaseZ);
          cMesh.castShadow = !isSoftwareGl;
          upright.add(cMesh);
        }
        if (step.projectileGeo) {
          const pMesh = new THREE.Mesh(step.projectileGeo, projMat);
          pMesh.position.set(0, 0, ammoChain.uprightProjZ);
          pMesh.castShadow = !isSoftwareGl;
          upright.add(pMesh);
        }
        return upright;
      };

      const showcaseSpecimen = buildSpecimenNode();
      showcaseSpecimen.position.set(0, 0.004, 0);
      stepGroup.add(showcaseSpecimen);

      const meta: InspectablePartMeta = {
        partKey: `AmmoCartridge_LOD${i}`,
        displayName: `Cartridge LOD${i} (${payloadTitle})`,
        subtitle: `${step.label} · ${step.triCount}t`,
        mountKind: 'ammo-part',
        triCount: step.triCount,
        anchorBias: 'top',
      };
      stepGroup.userData.inspectMeta = meta;
      stepGroup.traverse((c) => {
        c.userData.inspectMeta = meta;
      });
      root.add(stepGroup);

      // Register matching level into the live auto-switching THREE.LOD specimen behind the row
      const lodLevelObj = buildSpecimenNode();
      liveLod.addLevel(lodLevelObj, step.lodSwitchDistanceM);
    }

    const liveGroup = new THREE.Group();
    liveGroup.position.set(0, 0, liveRowZ);
    const livePlinthGeo = new THREE.CylinderGeometry(plinthRTop * 1.15, plinthRBot * 1.18, 0.008, 12);
    ownedGeos.push(livePlinthGeo);
    const livePlinthMesh = new THREE.Mesh(livePlinthGeo, helpers.pedestalMat);
    livePlinthMesh.receiveShadow = true;
    liveGroup.add(livePlinthMesh);
    liveGroup.add(liveLod);

    const liveMeta: InspectablePartMeta = {
      partKey: 'AmmoCartridge_LiveLOD',
      displayName: `Live THREE.LOD (${payloadTitle})`,
      subtitle: `Auto-switches ${steps[0]?.sides ?? 20}-gon → 2-gon on camera zoom`,
      mountKind: 'ammo-part',
      triCount: steps[0]?.triCount ?? 0,
      anchorBias: 'top',
    };
    liveGroup.userData.inspectMeta = liveMeta;
    liveGroup.traverse((c) => {
      c.userData.inspectMeta = liveMeta;
    });
    root.add(liveGroup);

    return {
      root,
      liveLod,
      dispose: () => {
        for (let i = 0; i < ownedGeos.length; i++) {
          ownedGeos[i].dispose();
        }
      },
    };
  }, [
    ammoChain,
    ammoSpec.payload,
    ammoBillboardRes,
    casingMat,
    projMat,
    uvOverride,
    helpers.ammoBaseMat,
    helpers.pedestalMat,
    isSoftwareGl,
  ]);

  useEffect(() => {
    ammoLiveLodRef.current = ammoRunwayBundle.liveLod;
    if (workspace === 'ammo') {
      ammoRunwayBundle.liveLod.update(camera);
    }
    activeRootsRef.current[1] = workspace === 'ammo' ? ammoStageGroupRef.current : null;
    syncHighlights();
    return () => {
      if (ammoLiveLodRef.current === ammoRunwayBundle.liveLod) {
        ammoLiveLodRef.current = null;
      }
      ammoRunwayBundle.dispose();
    };
  }, [ammoRunwayBundle, workspace, camera, syncHighlights]);

  return (
    <>
      <StudioEnvironment />
      <color attach="background" args={['#182030']} />
      <Stars
        radius={180}
        depth={60}
        count={isSoftwareGl ? 400 : 1200}
        factor={3}
        saturation={0}
        fade
        speed={0}
      />

      <hemisphereLight args={[0xdbeafe, 0x1e293b, 1.05]} />
      <directionalLight
        position={[-1.5, 2.3, 1.6]}
        intensity={2.1}
        color={0xfff7ec}
        castShadow={!isSoftwareGl}
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-0.95}
        shadow-camera-right={0.95}
        shadow-camera-top={0.95}
        shadow-camera-bottom={-0.95}
        shadow-camera-near={0.2}
        shadow-camera-far={6}
        shadow-bias={-0.0005}
        shadow-normalBias={0.01}
      />
      <directionalLight position={[1.8, 1.5, -1.5]} intensity={1.35} color={0xcbd5e1} />

      {!adsMode && (
        <OrbitControls
          ref={(ctrl) => {
            if (ctrl && !orbitRef.current) {
              ctrl.target.set(0, -0.012, 0.03);
              ctrl.update();
            }
            orbitRef.current = ctrl;
          }}
          makeDefault
          enableDamping={!isSoftwareGl}
          dampingFactor={0.08}
          autoRotate={false}
          minDistance={0.12}
          maxDistance={3.6}
          maxPolarAngle={Math.PI * 0.56}
          onStart={() => {
            orbitDraggingRef.current = true;
            visualRef.current.camLerpPos = null;
            visualRef.current.camLerpTarget = null;
          }}
          onChange={() => {
            if (workspace === 'ammo' && ammoLiveLodRef.current) {
              ammoLiveLodRef.current.update(camera);
            }
          }}
          onEnd={() => {
            orbitDraggingRef.current = false;
            invalidate();
          }}
        />
      )}

      <CadWorkbenchFloor />
      <Bvh firstHitOnly>
        <RangeTargetLane ref={rangeLaneRef} visible={!isAmmoStage && !externalModel} />
      </Bvh>

      {openMenu && (
        <ConnectedSpatialPartMenu
          anchorPos={openMenu.anchorPos}
          meta={openMenu.meta}
          railSlotCount={rig.railSlotCount}
          onClose={closeSpatialMenu}
          onActuateMechanism={actuatePartByMeta}
          onJumpNextUntagged={handleJumpNextUntagged}
        />
      )}

      <group visible={!isAmmoStage}>
        <Bvh firstHitOnly>
          <group ref={weaponPivotRef}>
            <primitive
              object={activeRoot}
              onPointerOver={handleUniversalPointerOver}
              onPointerOut={handleUniversalPointerOut}
              onClick={handleUniversalClick}
            />
            {!externalModel &&
              workspace === 'workbench' &&
              explodeMode === 'assembly' &&
              !adsMode &&
              rig.vacantSockets.map((sock) => (
                <group
                  key={sock.id}
                  name={`GhostPreview_${sock.id}`}
                  position={sock.position}
                  scale={sock.size}
                  onPointerOver={(e) => {
                    if (isSpatialUiPointerActive()) return;
                    e.stopPropagation();
                    if (hoverDomRef?.current) {
                      hoverDomRef.current.textContent = `${sock.id} · Vacant Snap Socket`;
                    }
                  }}
                  onPointerOut={() => {
                    if (hoverDomRef?.current) hoverDomRef.current.textContent = '';
                  }}
                  onClick={(e) => {
                    if (isSpatialUiPointerActive()) return;
                    e.stopPropagation();
                    setOpenMenu({
                      meta: {
                        partKey: sock.id,
                        displayName: sock.label,
                        subtitle: `Snap Attachment · ${sock.id}`,
                        mountKind: sock.mountKind,
                        triCount: 0,
                        anchorBias: sock.mountKind === 'bottom-rail' ? 'bottom' : sock.mountKind === 'muzzle' ? 'front' : 'top',
                      },
                      anchorPos: [
                        sock.position[0],
                        sock.position[1] + sock.size[1] * 0.75 + 0.025,
                        sock.position[2],
                      ],
                    });
                  }}
                >
                  <mesh geometry={helpers.vacantSocketBoxGeo} material={helpers.vacantSocketGhostMat} />
                  <lineSegments geometry={helpers.vacantSocketEdgesGeo} material={helpers.vacantSocketEdgeMat} />
                </group>
              ))}
          </group>
        </Bvh>

        <ConnectedPipScope
          rig={rig}
          mats={mats}
          active={!isAmmoStage && !externalModel}
          isSoftwareGl={isSoftwareGl}
        />

        <ConnectedBallisticLaser
          rig={rig}
          rangeLaneRef={rangeLaneRef}
          convergedTargetRef={convergedLaserTargetRef}
          visible={!isAmmoStage && !externalModel}
        />

        {showBvhBounds && bvhWireGeo && (
          <lineSegments geometry={bvhWireGeo} material={helpers.bvhLineMat} renderOrder={4} />
        )}

        <group ref={droppedMagContainerRef} visible={!externalModel} />

        <mesh
          ref={muzzleFlashRef}
          geometry={helpers.muzzleConeGeo}
          material={helpers.muzzleConeMat}
          visible={false}
          rotation={[Math.PI / 2, 0, 0]}
        />

        {/* <= 4 pooled unshadowed dynamic PointLights: muzzle, 2 luminous bolts, impact flash */}
        <pointLight ref={muzzleLightRef} color={0xffb84d} intensity={0} distance={4.5} decay={2} castShadow={false} />
        <pointLight ref={projLight0Ref} color={0xffffff} intensity={0} distance={10} decay={2} castShadow={false} />
        <pointLight ref={projLight1Ref} color={0xffffff} intensity={0} distance={10} decay={2} castShadow={false} />
        <pointLight ref={impactLightRef} color={0xfef08a} intensity={0} distance={14} decay={2} castShadow={false} />

        {!externalModel &&
          showIkAnchors &&
          cfg.anchors.map((a) => {
            if (!rig.ikNodes[a.id]) return null;
            const isSel = selectedIkAnchor === a.id;
            return (
              <IkAnchorDot
                key={a.id}
                groupRef={(el) => {
                  ikVisualRefs.current[a.id] = el;
                }}
                label={a.label}
                color={a.color}
                selected={isSel}
                helpers={helpers}
                hoverDomRef={hoverDomRef}
                onSelect={() => {
                  const s = useArmoryStore.getState();
                  s.selectPart(null);
                  s.selectIkAnchor(isSel ? null : a.id);
                }}
              />
            );
          })}

        <instancedMesh
          ref={casingLod0Ref}
          args={[ammoLods.casingLod0, casingMat, MAX_CASINGS]}
          frustumCulled={false}
          castShadow={!isSoftwareGl}
          visible={!externalModel}
        />
        <instancedMesh
          ref={casingLod1Ref}
          args={[ammoLods.casingLod1, casingMat, MAX_CASINGS]}
          frustumCulled={false}
          visible={!externalModel}
        />
        <instancedMesh
          ref={casingLod2Ref}
          args={[ammoLods.casingLod2, casingMat, MAX_CASINGS]}
          frustumCulled={false}
          visible={!externalModel}
        />
        <instancedMesh
          ref={projectileInstRef}
          args={[helpers.boltGeo, uvOverride ?? helpers.boltMat, MAX_PROJECTILES]}
          frustumCulled={false}
          visible={!externalModel}
        />
        <instancedMesh
          ref={impactShardInstRef}
          args={[helpers.shardGeo, helpers.shardMat, MAX_IMPACT_SHARDS]}
          frustumCulled={false}
          visible={!externalModel}
        />
      </group>

      {isAmmoStage && (
        <Bvh firstHitOnly>
          <group
            ref={ammoStageGroupRef}
            position={[0, -0.025, 0]}
            onPointerOver={handleUniversalPointerOver}
            onPointerOut={handleUniversalPointerOut}
            onClick={handleUniversalClick}
          >
            <primitive object={ammoRunwayBundle.root} />
          </group>
        </Bvh>
      )}

      {!isAmmoStage && !externalModel && showIkAnchors && selectedIkObj && (
        <TransformControls
          object={selectedIkObj}
          mode="translate"
          space="local"
          size={1.05}
          onMouseDown={() => {
            if (orbitRef.current) orbitRef.current.enabled = false;
          }}
          onMouseUp={() => {
            if (orbitRef.current) orbitRef.current.enabled = true;
          }}
        />
      )}

      {!isAmmoStage && !externalModel && moveGizmoEnabled && selectedPart && selectedPartObj && (
        <>
          <TransformControls
            object={selectedPartObj}
            mode={gizmoMode}
            space="local"
            size={1.05}
            onObjectChange={() => {
              if (!selectedPartObj || !gizmoHudGroupRef.current) return;
              const camDist = camera.position.distanceTo(gizmoHudGroupRef.current.position);
              if (gizmoMode === 'scale') {
                selectedPartObj.scale.set(
                  THREE.MathUtils.clamp(selectedPartObj.scale.x, 0.35, 3.0),
                  THREE.MathUtils.clamp(selectedPartObj.scale.y, 0.35, 3.0),
                  THREE.MathUtils.clamp(selectedPartObj.scale.z, 0.35, 3.0)
                );
                setGizmoLiveReadout(
                  selectedPart,
                  'scale',
                  selectedPartObj.scale.x,
                  selectedPartObj.scale.y,
                  selectedPartObj.scale.z,
                  camDist
                );
              } else {
                const base = rig.basePositions[selectedPart];
                if (!base) return;
                setGizmoLiveReadout(
                  selectedPart,
                  'translate',
                  selectedPartObj.position.x - base.x,
                  selectedPartObj.position.y - base.y,
                  selectedPartObj.position.z - base.z,
                  camDist
                );
              }
            }}
            onMouseDown={() => {
              draggingPartRef.current = true;
              if (orbitRef.current) orbitRef.current.enabled = false;
            }}
            onMouseUp={() => {
              draggingPartRef.current = false;
              if (orbitRef.current) orbitRef.current.enabled = true;
              if (!selectedPartObj) return;
              const s = useArmoryStore.getState();
              if (gizmoMode === 'scale') {
                s.updatePartScale(selectedPart, [
                  Number(THREE.MathUtils.clamp(selectedPartObj.scale.x, 0.35, 3.0).toFixed(3)),
                  Number(THREE.MathUtils.clamp(selectedPartObj.scale.y, 0.35, 3.0).toFixed(3)),
                  Number(THREE.MathUtils.clamp(selectedPartObj.scale.z, 0.35, 3.0).toFixed(3)),
                ]);
              } else {
                const base = rig.basePositions[selectedPart];
                if (!base) return;
                s.updatePartOffset(selectedPart, [
                  Number((selectedPartObj.position.x - base.x).toFixed(4)),
                  Number((selectedPartObj.position.y - base.y).toFixed(4)),
                  Number((selectedPartObj.position.z - base.z).toFixed(4)),
                ]);
              }
            }}
          />
          <ConnectedSpatialGizmoHud groupRef={gizmoHudGroupRef} selectedPart={selectedPart} />
        </>
      )}
    </>
  );
};

const IkAnchorDot: React.FC<{
  groupRef: (el: THREE.Group | null) => void;
  label: string;
  color: string;
  selected: boolean;
  helpers: SharedHelperGeometries;
  hoverDomRef?: React.RefObject<HTMLSpanElement | null>;
  onSelect: () => void;
}> = ({ groupRef, label, color, selected, helpers, hoverDomRef, onSelect }) => {
  const [dotHovered, setDotHovered] = useState(false);
  useCursor(dotHovered);

  const dotMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: selected ? '#ffffff' : color,
        depthTest: false,
      }),
    [color, selected]
  );
  useEffect(() => () => dotMat.dispose(), [dotMat]);

  return (
    <group ref={groupRef}>
      <mesh
        geometry={selected ? helpers.ikSphereSelGeo : helpers.ikSphereGeo}
        material={dotMat}
        onPointerOver={(e) => {
          if (isSpatialUiPointerActive()) return;
          e.stopPropagation();
          setDotHovered(true);
          if (hoverDomRef?.current) {
            hoverDomRef.current.textContent = `${label} · IK Socket`;
          }
        }}
        onPointerOut={() => {
          setDotHovered(false);
          if (hoverDomRef?.current) hoverDomRef.current.textContent = '';
        }}
        onClick={(e) => {
          if (isSpatialUiPointerActive()) return;
          e.stopPropagation();
          onSelect();
        }}
      />
      {selected && <mesh geometry={helpers.ikRingGeo} material={helpers.ikRingMat} />}
    </group>
  );
};

export const ArmoryScene: React.FC<ArmorySceneProps> = (props) => {
  const isSoftwareGl = useMemo(() => detectSoftwareGl(), []);
  const [contextLost, setContextLost] = useState(false);
  const closeMenuRef = useRef<(() => void) | null>(null);
  const clearHoverRef = useRef<(() => void) | null>(null);
  const aimDeltaRef = useRef<((dx: number, dy: number) => void) | null>(null);
  const prevPtrRef = useRef<{ x: number; y: number } | null>(null);

  return (
    <div
      className="w-full h-full relative"
      onPointerMove={(e) => {
        if (!useArmoryStore.getState().adsMode) {
          prevPtrRef.current = null;
          return;
        }
        if (prevPtrRef.current) {
          aimDeltaRef.current?.(
            e.clientX - prevPtrRef.current.x,
            e.clientY - prevPtrRef.current.y
          );
        }
        prevPtrRef.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerLeave={() => {
        prevPtrRef.current = null;
        clearHoverRef.current?.();
      }}
    >
      {contextLost && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[var(--surface-0)] text-zinc-300 text-xs font-mono">
          WebGL context paused — restoring GPU viewport...
        </div>
      )}
      <Canvas
        style={{ touchAction: 'none' }}
        frameloop={isSoftwareGl ? 'demand' : 'always'}
        shadows={!isSoftwareGl}
        dpr={isSoftwareGl ? 1 : [1, 2]}
        camera={{ position: [-0.42, 0.12, 0.34], fov: 38, near: 0.01, far: 750 }}
        gl={{
          antialias: !isSoftwareGl,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.06,
          powerPreference: 'high-performance',
          localClippingEnabled: true,
        }}
        onCreated={({ gl }) => {
          gl.domElement.style.touchAction = 'none';
        }}
        onPointerMissed={() => {
          if (isSpatialUiPointerActive()) return;
          closeMenuRef.current?.();
          const s = useArmoryStore.getState();
          s.selectIkAnchor(null);
          if (!s.moveGizmoEnabled) s.selectPart(null);
        }}
      >
        <WebGLContextLifecycle onChange={setContextLost} />
        <ArmoryWorld
          {...props}
          openMenuKeySignalRef={closeMenuRef}
          clearHoverSignalRef={clearHoverRef}
          aimDeltaSignalRef={aimDeltaRef}
          isSoftwareGl={isSoftwareGl}
        />
      </Canvas>
    </div>
  );
};
