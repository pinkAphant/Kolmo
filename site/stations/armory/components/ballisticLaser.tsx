import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { RANGE_BACKSTOP_Z, RANGE_FLOOR_Y } from '../engine/ballistics';
import { BuiltWeaponRig } from '../engine/proceduralGeometry';
import { RangeLaneHandle, setScopeRangeMeters } from './pipScopeOptic';

const FLOOR_Y = RANGE_FLOOR_Y;
const MAX_LASER_RANGE_M = RANGE_BACKSTOP_Z + 5.0;

/** Exact radius & side count matching `LAM_EmitterAperture` (`CircleGeometry(0.005, 8)`). */
export const LAM_LENS_RADIUS = 0.005;
export const LAM_LENS_SIDES = 8;

// Pre-allocated scratch helpers (zero per-frame GC allocations)
const _raycaster = new THREE.Raycaster();
const _origin = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _invQuat = new THREE.Quaternion();
const _dir = new THREE.Vector3();
const _hitPoint = new THREE.Vector3();
const _localHit = new THREE.Vector3();
const _hitNormal = new THREE.Vector3();
const _dotQuat = new THREE.Quaternion();
const _unitZ = new THREE.Vector3(0, 0, 1);
const _normalMat = new THREE.Matrix3();
const _intersections: THREE.Intersection[] = [];

/**
 * Builds an indexed 16-vertex 8-sided octagonal laser beam tube whose near-ring vertices `0..7`
 * sit at `(LAM_LENS_RADIUS * cos(k * pi / 4), LAM_LENS_RADIUS * sin(k * pi / 4), 0)`,
 * sharing exact 3D world-space vertex positions with `LAM_EmitterAperture`.
 */
export function createLamBeamGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array(LAM_LENS_SIDES * 2 * 3);

  for (let i = 0; i < LAM_LENS_SIDES; i++) {
    const a = (i / LAM_LENS_SIDES) * Math.PI * 2;
    const cx = Math.cos(a) * LAM_LENS_RADIUS;
    const cy = Math.sin(a) * LAM_LENS_RADIUS;

    const nearIdx = i * 3;
    positions[nearIdx] = cx;
    positions[nearIdx + 1] = cy;
    positions[nearIdx + 2] = 0;

    const farIdx = (LAM_LENS_SIDES + i) * 3;
    positions[farIdx] = cx;
    positions[farIdx + 1] = cy;
    positions[farIdx + 2] = 1.0;
  }

  const indices = new Uint16Array(LAM_LENS_SIDES * 6);
  for (let i = 0; i < LAM_LENS_SIDES; i++) {
    const next = (i + 1) % LAM_LENS_SIDES;
    const nearA = i;
    const nearB = next;
    const farA = LAM_LENS_SIDES + i;
    const farB = LAM_LENS_SIDES + next;
    const base = i * 6;
    indices[base] = nearA;
    indices[base + 1] = farA;
    indices[base + 2] = farB;
    indices[base + 3] = nearA;
    indices[base + 4] = farB;
    indices[base + 5] = nearB;
  }

  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  return geo;
}

export interface BallisticLaserProps {
  rig: BuiltWeaponRig;
  rangeLaneRef: React.RefObject<RangeLaneHandle | null>;
  laserEnabled: boolean;
  boreRangefinderActive: boolean;
  /** World-space Point-Of-Aim at active sight zero distance so laser converges with sightline */
  convergedTargetRef?: React.RefObject<THREE.Vector3 | null>;
  wireframe?: boolean;
  visible: boolean;
}

/**
 * Sight-zeroed converging aiming laser.
 * Originates from `Socket_LaserEmitter` with an 8-gon `r = 5.0 mm` aperture matching `LAM_EmitterAperture`
 * vertex-for-vertex, converging onto the active optic's `POA(zeroDistanceM)` up to 520m.
 */
export const BallisticLaser: React.FC<BallisticLaserProps> = ({
  rig,
  rangeLaneRef,
  laserEnabled,
  boreRangefinderActive,
  convergedTargetRef,
  wireframe = false,
  visible,
}) => {
  const beamRef = useRef<THREE.Mesh | null>(null);
  const dotGroupRef = useRef<THREE.Group | null>(null);
  const rangeFrameSkipRef = useRef(0);

  const assets = useMemo(() => {
    const beamGeo = createLamBeamGeometry();

    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xff2438,
      transparent: true,
      opacity: 0.56,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const dotCoreGeo = new THREE.CircleGeometry(0.0095, LAM_LENS_SIDES);
    const dotCoreMat = new THREE.MeshBasicMaterial({
      color: 0xffd5da,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const dotHaloGeo = new THREE.RingGeometry(0.0096, 0.024, LAM_LENS_SIDES);
    const dotHaloMat = new THREE.MeshBasicMaterial({
      color: 0xff1a30,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    return {
      beamGeo,
      beamMat,
      dotCoreGeo,
      dotCoreMat,
      dotHaloGeo,
      dotHaloMat,
      dispose: () => {
        beamGeo.dispose();
        beamMat.dispose();
        dotCoreGeo.dispose();
        dotCoreMat.dispose();
        dotHaloGeo.dispose();
        dotHaloMat.dispose();
      },
    };
  }, []);

  useEffect(() => {
    const isWire = Boolean(wireframe);
    assets.beamMat.wireframe = isWire;
    assets.beamMat.opacity = isWire ? 0.95 : 0.56;
    assets.beamMat.needsUpdate = true;
    assets.dotCoreMat.wireframe = isWire;
    assets.dotHaloMat.wireframe = isWire;
  }, [assets, wireframe]);

  useEffect(() => () => assets.dispose(), [assets]);

  useFrame(() => {
    const beam = beamRef.current;
    const dotGroup = dotGroupRef.current;
    const emitter = rig.laserEmitterNode;
    const showBeam = visible && laserEnabled && Boolean(emitter);

    if (!showBeam) {
      if (beam) beam.visible = false;
      if (dotGroup) dotGroup.visible = false;
    }

    const sourceNode = showBeam ? emitter : boreRangefinderActive ? rig.scopeCameraAnchor : null;
    if (!visible || !sourceNode) return;

    if (!showBeam) {
      rangeFrameSkipRef.current = (rangeFrameSkipRef.current + 1) & 3;
      if (rangeFrameSkipRef.current !== 0) return;
    }

    sourceNode.getWorldPosition(_origin);
    sourceNode.getWorldQuaternion(_quat);
    const converged = convergedTargetRef?.current;
    if (showBeam && converged) {
      _dir.subVectors(converged, _origin).normalize();
    } else {
      _dir.set(0, 0, 1).applyQuaternion(_quat).normalize();
    }

    let bestDist = MAX_LASER_RANGE_M;
    let didHit = false;
    _hitNormal.copy(_dir).negate();

    const laneGroup = rangeLaneRef.current?.getRaycastGroup();
    if (laneGroup && laneGroup.visible) {
      _raycaster.set(_origin, _dir);
      _raycaster.near = 0.03;
      _raycaster.far = MAX_LASER_RANGE_M;
      _intersections.length = 0;
      _raycaster.intersectObject(laneGroup, true, _intersections);
      if (_intersections.length > 0) {
        const first = _intersections[0];
        bestDist = first.distance;
        _hitPoint.copy(first.point);
        if (first.face) {
          _normalMat.getNormalMatrix(first.object.matrixWorld);
          _hitNormal.copy(first.face.normal).applyMatrix3(_normalMat).normalize();
          if (_hitNormal.dot(_dir) > 0) _hitNormal.negate();
        }
        didHit = true;
      }
    }

    if (_dir.y < -0.0005) {
      const floorT = (FLOOR_Y - _origin.y) / _dir.y;
      if (floorT > 0.04 && floorT < bestDist) {
        bestDist = floorT;
        _hitPoint.copy(_origin).addScaledVector(_dir, floorT);
        _hitNormal.set(0, 1, 0);
        didHit = true;
      }
    }

    if (!didHit) {
      _hitPoint.copy(_origin).addScaledVector(_dir, bestDist);
    }

    setScopeRangeMeters(Math.round(bestDist * 10) / 10);

    if (showBeam && beam && dotGroup) {
      beam.visible = true;
      beam.position.copy(_origin);
      beam.quaternion.copy(_quat);
      beam.scale.set(1, 1, 1);

      _invQuat.copy(_quat).invert();
      _localHit.subVectors(_hitPoint, _origin).applyQuaternion(_invQuat);

      const farRadius = LAM_LENS_RADIUS * THREE.MathUtils.clamp(1 + bestDist * 0.004, 1, 2.2);
      const posAttr = assets.beamGeo.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      for (let i = 0; i < LAM_LENS_SIDES; i++) {
        const a = (i / LAM_LENS_SIDES) * Math.PI * 2;
        const farIdx = (LAM_LENS_SIDES + i) * 3;
        arr[farIdx] = _localHit.x + Math.cos(a) * farRadius;
        arr[farIdx + 1] = _localHit.y + Math.sin(a) * farRadius;
        arr[farIdx + 2] = _localHit.z;
      }
      posAttr.needsUpdate = true;

      dotGroup.visible = true;
      dotGroup.position.copy(_hitPoint).addScaledVector(_hitNormal, 0.004);
      _dotQuat.setFromUnitVectors(_unitZ, _hitNormal);
      dotGroup.quaternion.copy(_dotQuat);
      const dotScale = THREE.MathUtils.clamp(0.65 + bestDist * 0.042, 0.7, 22.0);
      dotGroup.scale.setScalar(dotScale);
    }
  });

  return (
    <group name="Ballistic_Laser_System">
      <mesh
        ref={beamRef}
        geometry={assets.beamGeo}
        material={assets.beamMat}
        visible={false}
        frustumCulled={false}
      />
      <group ref={dotGroupRef} visible={false}>
        <mesh geometry={assets.dotHaloGeo} material={assets.dotHaloMat} />
        <mesh geometry={assets.dotCoreGeo} material={assets.dotCoreMat} />
      </group>
    </group>
  );
};
