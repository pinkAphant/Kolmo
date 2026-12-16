import React, { useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { ArmoryMaterials } from '../engine/materials';
import { BuiltWeaponRig } from '../engine/proceduralGeometry';
import { renderScopeFrame } from '../engine/renderState';
import type {
  OpticAttachmentId,
  ScopeZoomLevel,
  SightZeroPresetM,
  ThermalPaletteId,
} from '../types/physicsSchema';
import {
  getTargetStandHeight,
  RANGE_BACKSTOP_Z,
  RANGE_FLOOR_Y,
  RANGE_TARGETS_CONFIG,
  type RangeTargetSpec,
} from '../engine/ballistics';
import type { TargetPlateSimState } from '../engine/simSolver';

export { RANGE_TARGETS_CONFIG, type RangeTargetSpec };

const PALETTE_LABELS: Record<ThermalPaletteId, string> = {
  ironbow: 'IR Ironbow',
  'white-hot': 'IR White-Hot',
  'nv-green': 'NV Phosphor',
};

export function formatScopeOpticHeader(
  optic: OpticAttachmentId,
  scopeZoom: ScopeZoomLevel,
  thermalPalette: ThermalPaletteId,
  zeroDistanceM: SightZeroPresetM
): string {
  return optic === 'thermal-ir'
    ? `${PALETTE_LABELS[thermalPalette]} · ${zeroDistanceM}m Zero`
    : `FFP ${scopeZoom}x · ${zeroDistanceM}m Zero`;
}

let scopeRangeM = 0;
let scopeTargetHit = '';
let scopeRangeEl: HTMLSpanElement | null = null;

function syncScopeRangeDom(): void {
  if (!scopeRangeEl) return;
  const rangeStr = scopeRangeM > 0.05 ? `${scopeRangeM.toFixed(1)}m` : '---.-m';
  const next = scopeTargetHit ? `${rangeStr} · ${scopeTargetHit}` : `Range ${rangeStr}`;
  if (scopeRangeEl.textContent !== next) scopeRangeEl.textContent = next;
}

export function bindScopeRangeElement(el: HTMLSpanElement | null): void {
  scopeRangeEl = el;
  if (el) syncScopeRangeDom();
}

export function setScopeRangeMeters(dist: number): void {
  if (scopeRangeM !== dist) {
    scopeRangeM = dist;
    syncScopeRangeDom();
  }
}

export interface RangeLaneHandle {
  getRaycastGroup: () => THREE.Group | null;
  syncTargets: (targets: readonly TargetPlateSimState[]) => void;
  notifyTargetHit: (label: string) => void;
}

const FLOOR_Y = RANGE_FLOOR_Y;

// Pre-allocated scratch helpers (zero GC inside useFrame)
const _scopeOrigin = new THREE.Vector3();
const _scopeQuat = new THREE.Quaternion();
const _scopeFwd = new THREE.Vector3();
const _scopeUp = new THREE.Vector3();
const _scopeLookAt = new THREE.Vector3();

/**
 * 520m downrange ballistic firing lane along +Z with unobstructed zeroing stations
 * at 50m, 100m, 150m, 200m, and 500m across Steel, Wood Timber, and Reinforced Concrete targets.
 * Every material enforces `flatShading: true`.
 */
export const RangeTargetLane: React.FC<{
  ref?: React.Ref<RangeLaneHandle>;
  visible: boolean;
}> = ({ ref, visible }) => {
  const laneGroupRef = useRef<THREE.Group | null>(null);
  const plateRefs = useRef<(THREE.Group | null)[]>([]);
  const hitFlashTimerRef = useRef(0);

  const assets = useMemo(() => {
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x363c48,
      roughness: 0.38,
      metalness: 0.85,
      flatShading: true,
    });
    const woodMat = new THREE.MeshStandardMaterial({
      color: 0x8b5a2b,
      roughness: 0.86,
      metalness: 0.04,
      flatShading: true,
    });
    const woodTrimMat = new THREE.MeshStandardMaterial({
      color: 0x5c3a1d,
      roughness: 0.9,
      metalness: 0.05,
      flatShading: true,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x6e737b,
      roughness: 0.92,
      metalness: 0.06,
      flatShading: true,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x1c1f25,
      roughness: 0.65,
      metalness: 0.55,
      flatShading: true,
    });
    const thermalCoreMat = new THREE.MeshStandardMaterial({
      color: 0xff8a3d,
      emissive: new THREE.Color(0xff5a1f),
      emissiveIntensity: 1.85,
      roughness: 0.35,
      metalness: 0.1,
      flatShading: true,
    });
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xf4f4f5,
      emissive: new THREE.Color(0xd4d4d8),
      emissiveIntensity: 0.22,
      roughness: 0.48,
      metalness: 0.2,
      flatShading: true,
    });
    const backstopMat = new THREE.MeshStandardMaterial({
      color: 0x14161b,
      roughness: 0.9,
      metalness: 0.15,
      flatShading: true,
    });
    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: new THREE.Color(0xb45309),
      emissiveIntensity: 0.35,
      roughness: 0.6,
      metalness: 0.2,
      flatShading: true,
    });

    const baseGeo = new THREE.BoxGeometry(0.34, 0.024, 0.24);
    const postGeo = new THREE.BoxGeometry(0.042, 1.0, 0.042);
    const torsoGeo = new THREE.BoxGeometry(0.28, 0.42, 0.024);
    const headGeo = new THREE.CylinderGeometry(0.072, 0.072, 0.024, 8).rotateX(Math.PI / 2);
    const woodUprightGeo = new THREE.BoxGeometry(0.032, 0.52, 0.036);
    const concreteFootingGeo = new THREE.BoxGeometry(0.32, 0.08, 0.09);
    const coreGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.028, 8).rotateX(Math.PI / 2);
    const bullGeo = new THREE.RingGeometry(0.072, 0.095, 12);
    const backstopGeo = new THREE.BoxGeometry(26, 7.5, 0.8);
    const stripeGeo = new THREE.BoxGeometry(26, 0.18, 0.84);
    const laneFloorGeo = new THREE.PlaneGeometry(24, 535);
    const laneFloorMat = new THREE.MeshStandardMaterial({
      color: 0x0e0e10,
      roughness: 0.98,
      metalness: 0,
      envMapIntensity: 0.05,
      flatShading: true,
    });
    const laneMarkerMat = new THREE.MeshStandardMaterial({
      color: 0x24262d,
      roughness: 0.92,
      metalness: 0.05,
      flatShading: true,
    });
    const markerGeo = new THREE.BoxGeometry(14, 0.008, 0.14);

    return {
      steelMat,
      woodMat,
      woodTrimMat,
      concreteMat,
      frameMat,
      thermalCoreMat,
      ringMat,
      backstopMat,
      stripeMat,
      baseGeo,
      postGeo,
      torsoGeo,
      headGeo,
      woodUprightGeo,
      concreteFootingGeo,
      coreGeo,
      bullGeo,
      backstopGeo,
      stripeGeo,
      laneFloorGeo,
      laneFloorMat,
      laneMarkerMat,
      markerGeo,
      dispose: () => {
        steelMat.dispose();
        woodMat.dispose();
        woodTrimMat.dispose();
        concreteMat.dispose();
        frameMat.dispose();
        thermalCoreMat.dispose();
        ringMat.dispose();
        backstopMat.dispose();
        stripeMat.dispose();
        baseGeo.dispose();
        postGeo.dispose();
        torsoGeo.dispose();
        headGeo.dispose();
        woodUprightGeo.dispose();
        concreteFootingGeo.dispose();
        coreGeo.dispose();
        bullGeo.dispose();
        backstopGeo.dispose();
        stripeGeo.dispose();
        laneFloorGeo.dispose();
        laneFloorMat.dispose();
        laneMarkerMat.dispose();
        markerGeo.dispose();
      },
    };
  }, []);

  useEffect(() => () => assets.dispose(), [assets]);

  useImperativeHandle(ref, () => ({
    getRaycastGroup: () => laneGroupRef.current,
    syncTargets: (targets: readonly TargetPlateSimState[]) => {
      const count = Math.min(targets.length, plateRefs.current.length);
      for (let i = 0; i < count; i++) {
        const grp = plateRefs.current[i];
        if (grp) grp.rotation.x = targets[i].kickAngle;
      }
    },
    notifyTargetHit: (label: string) => {
      scopeTargetHit = `Hit ${label}`;
      syncScopeRangeDom();
      hitFlashTimerRef.current = 1.4;
    },
  }));

  useFrame((_, rawDt) => {
    if (hitFlashTimerRef.current <= 0) return;
    const dt = Math.min(rawDt, 0.04);
    hitFlashTimerRef.current -= dt;
    if (hitFlashTimerRef.current <= 0) {
      scopeTargetHit = '';
      syncScopeRangeDom();
    }
  });

  return (
    <group ref={laneGroupRef} name="Range_TargetLane" visible={visible}>
      {/* Extended 520m ballistic range floor */}
      <mesh
        geometry={assets.laneFloorGeo}
        material={assets.laneFloorMat}
        position={[0, FLOOR_Y - 0.004, 265]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
      />

      {/* Distance reference strips at 15m, 25m, 50m, 100m, 150m, 200m, 300m, 400m, 500m */}
      {[15, 25, 50, 100, 150, 200, 300, 400, 500].map((z) => (
        <mesh
          key={z}
          geometry={assets.markerGeo}
          material={assets.laneMarkerMat}
          position={[0, FLOOR_Y + 0.004, z]}
        />
      ))}

      {/* Composite multi-material targets (Steel, Wood Timber, Concrete) with exact pivot alignment */}
      {RANGE_TARGETS_CONFIG.map((spec, idx) => {
        const standWorldH = getTargetStandHeight(spec.scale);
        const localPivotY = standWorldH / spec.scale;
        const bodyMat =
          spec.material === 'wood'
            ? assets.woodMat
            : spec.material === 'concrete'
              ? assets.concreteMat
              : assets.steelMat;

        return (
          <group key={spec.id} position={[spec.x, FLOOR_Y, spec.z]} scale={spec.scale}>
            <mesh geometry={assets.baseGeo} material={assets.frameMat} position={[0, 0.012, 0]} />
            <mesh
              geometry={assets.postGeo}
              material={spec.material === 'wood' ? assets.woodTrimMat : assets.frameMat}
              position={[0, localPivotY * 0.5, 0]}
              scale={[1, localPivotY, 1]}
            />
            <group
              ref={(el) => {
                plateRefs.current[idx] = el;
              }}
              position={[0, localPivotY, 0]}
            >
              <mesh geometry={assets.torsoGeo} material={bodyMat} position={[0, 0.21, 0]} />
              <mesh geometry={assets.headGeo} material={bodyMat} position={[0, 0.5, 0]} />
              {spec.material === 'wood' && (
                <>
                  <mesh
                    geometry={assets.woodUprightGeo}
                    material={assets.woodTrimMat}
                    position={[-0.132, 0.25, 0.006]}
                  />
                  <mesh
                    geometry={assets.woodUprightGeo}
                    material={assets.woodTrimMat}
                    position={[0.132, 0.25, 0.006]}
                  />
                </>
              )}
              {spec.material === 'concrete' && (
                <mesh
                  geometry={assets.concreteFootingGeo}
                  material={assets.frameMat}
                  position={[0, 0.03, 0]}
                />
              )}
              {/* Warm emissive core + outer bullseye ring at local (0, 0.24, -0.015) */}
              <mesh
                geometry={assets.coreGeo}
                material={assets.thermalCoreMat}
                position={[0, 0.24, -0.002]}
              />
              <mesh
                geometry={assets.bullGeo}
                material={assets.ringMat}
                position={[0, 0.24, -0.016]}
                rotation={[0, Math.PI, 0]}
              />
            </group>
          </group>
        );
      })}

      {/* Ballistic backstop baffle wall at 520m */}
      <group position={[0, FLOOR_Y + 3.75, RANGE_BACKSTOP_Z]}>
        <mesh geometry={assets.backstopGeo} material={assets.backstopMat} />
        <mesh geometry={assets.stripeGeo} material={assets.stripeMat} position={[0, -2.1, -0.04]} />
        <mesh geometry={assets.stripeGeo} material={assets.stripeMat} position={[0, 1.2, -0.04]} />
      </group>
    </group>
  );
};

export interface PipScopeOpticProps {
  rig: BuiltWeaponRig;
  mats: ArmoryMaterials;
  optic: OpticAttachmentId;
  scopeZoom: ScopeZoomLevel;
  thermalPalette: ThermalPaletteId;
  zeroDistanceM: SightZeroPresetM;
  adsMode: boolean;
  active: boolean;
  isSoftwareGl: boolean;
  onToggleAds: () => void;
}

/**
 * Picture-in-Picture secondary-camera renderer for variable zoom (2x-20x) and thermal scopes up to 520m.
 */
export const PipScopeOptic: React.FC<PipScopeOpticProps> = ({
  rig,
  mats,
  optic,
  scopeZoom,
  thermalPalette,
  zeroDistanceM,
  adsMode,
  active,
  isSoftwareGl,
  onToggleAds: _onToggleAds,
}) => {
  const { gl, scene } = useThree();
  const lastPipMsRef = useRef(0);
  const lastPipKeyRef = useRef('');

  const isPipOptic = active && (optic === 'zoom-scope' || optic === 'thermal-ir');

  const rtSize = isSoftwareGl ? 256 : 512;
  const renderTarget = useMemo(
    () =>
      new THREE.WebGLRenderTarget(rtSize, rtSize, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        depthBuffer: true,
      }),
    [rtSize]
  );

  const scopeCam = useMemo(() => new THREE.PerspectiveCamera(12, 1, 0.05, 750), []);

  useEffect(() => {
    return () => {
      mats.zoomScopeShader.uniforms.uHasFeed.value = 0.0;
      mats.zoomScopeShader.uniforms.uScopeTex.value = null;
      mats.thermalIrShader.uniforms.uHasFeed.value = 0.0;
      mats.thermalIrShader.uniforms.uScopeTex.value = null;
      renderTarget.dispose();
    };
  }, [renderTarget, mats]);

  useFrame(() => {
    if (!isPipOptic || !rig.scopeCameraAnchor || !rig.scopeOcularMesh) return;

    const pipKey = `${optic}:${scopeZoom}:${zeroDistanceM}:${adsMode ? 1 : 0}`;
    const nowMs = performance.now();
    if (isSoftwareGl && pipKey === lastPipKeyRef.current && nowMs - lastPipMsRef.current < 42) {
      return;
    }
    lastPipKeyRef.current = pipKey;
    lastPipMsRef.current = nowMs;

    const targetFov =
      optic === 'zoom-scope' ? THREE.MathUtils.clamp(50 / scopeZoom, 2.2, 26) : 16;
    if (Math.abs(scopeCam.fov - targetFov) > 0.02) {
      scopeCam.fov = targetFov;
      scopeCam.updateProjectionMatrix();
    }

    rig.scopeCameraAnchor.getWorldPosition(_scopeOrigin);
    rig.scopeCameraAnchor.getWorldQuaternion(_scopeQuat);
    _scopeFwd.set(0, 0, 1).applyQuaternion(_scopeQuat).normalize();
    _scopeUp.set(0, 1, 0).applyQuaternion(_scopeQuat).normalize();

    scopeCam.position.copy(_scopeOrigin);
    scopeCam.up.copy(_scopeUp);
    _scopeLookAt.copy(_scopeOrigin).addScaledVector(_scopeFwd, 25);
    scopeCam.lookAt(_scopeLookAt);
    scopeCam.updateMatrixWorld();

    renderScopeFrame(gl, scene, scopeCam, renderTarget, rig.scopeOcularMesh, null);

    if (optic === 'zoom-scope') {
      mats.zoomScopeShader.uniforms.uScopeTex.value = renderTarget.texture;
      mats.zoomScopeShader.uniforms.uHasFeed.value = 1.0;
      mats.zoomScopeShader.uniforms.uZoom.value = scopeZoom;
    } else {
      mats.thermalIrShader.uniforms.uScopeTex.value = renderTarget.texture;
      mats.thermalIrShader.uniforms.uHasFeed.value = 1.0;
      mats.thermalIrShader.uniforms.uPalette.value =
        thermalPalette === 'ironbow' ? 0.0 : thermalPalette === 'white-hot' ? 1.0 : 2.0;
    }
  });

  return null;
};
