import React, { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import type { EcctrlVehicleHandle } from '@pinkaphant/ecctrl/vehicle';
import { advanceSparkEmission, advanceSparkIntegration, SeededCosmeticRandom, sparkRatePerSecond } from '../engine/sparkSimulation';

const MAX_NOZZLES = 24;
const SPARK_COUNT = 192;
const SPARK_FIXED_DT = 1 / 120;
const UP = new THREE.Vector3(0, 1, 0);

interface SparkState {
  alive: number;
  maxLife: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  boost: boolean;
}

export interface ThrusterPlumeEmitterProps {
  vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
  /** Names of nozzles with static bells (vs spinning open rotor blades). */
  boosterNames?: ReadonlySet<string>;
  /** Measured nozzle-exit positions along each thruster's local +Y axis. */
  nozzleExitOffsets?: ReadonlyMap<string, number>;
  /** Deterministic cosmetic stream seed, independent from physical replay. */
  cosmeticSeed?: number;
}

/**
 * Pure example/viewer-layer imperative exhaust emitter.
 * Reads `vehicleRef.current.propellersInfo` in `useFrame` with zero allocations:
 * - `ambient` (`finalThrottle === 0`): subtle non-boosting idle glow ring inside each nozzle bell.
 * - `on` (`0 < finalThrottle <= 1`): flame envelope + incandescent core + streaming sparks.
 * - `max` (`finalThrottle > 1`): Mach shock-diamond afterburner lance + violet-cyan plasma burst.
 */
export const ThrusterPlumeEmitter: React.FC<ThrusterPlumeEmitterProps> = ({
  vehicleRef,
  boosterNames,
  nozzleExitOffsets,
  cosmeticSeed = 0x4b485233,
}) => {
  const outerRef = useRef<THREE.InstancedMesh>(null);
  const coreRef = useRef<THREE.InstancedMesh>(null);
  const ringRef = useRef<THREE.InstancedMesh>(null);
  const diamondRef = useRef<THREE.InstancedMesh>(null);
  const sparksRef = useRef<THREE.InstancedMesh>(null);

  const { coneGeo, ringGeo, diamondGeo, sparkGeo, outerMat, coreMat, ringMat, diamondMat, sparkMat } = useMemo(() => {
    // Cone tip at -Y, base at y=0 so scaling Y stretches exhaust straight out along local -Y (-worldThrustDir)
    const cGeo = new THREE.ConeGeometry(1, 1, 10, 1, true);
    cGeo.rotateX(Math.PI);
    cGeo.translate(0, -0.5, 0);

    const rGeo = new THREE.TorusGeometry(1, 0.22, 6, 12);
    rGeo.rotateX(Math.PI / 2);

    const dGeo = new THREE.OctahedronGeometry(1, 0);

    const sGeo = new THREE.OctahedronGeometry(1, 0);

    const oMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const iMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const aMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const spMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    return {
      coneGeo: cGeo,
      ringGeo: rGeo,
      diamondGeo: dGeo,
      sparkGeo: sGeo,
      outerMat: oMat,
      coreMat: iMat,
      ringMat: aMat,
      diamondMat: mMat,
      sparkMat: spMat,
    };
  }, []);

  const sparks = useMemo<SparkState[]>(
    () =>
      Array.from({ length: SPARK_COUNT }, () => ({
        alive: 0,
        maxLife: 0.25,
        px: 0,
        py: -9999,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        size: 0.04,
        boost: false,
      })),
    []
  );
  const sparkCursor = useRef(0);
  const sparkEmission = useMemo(() => new Float64Array(MAX_NOZZLES), []);
  const sparkIntegration = useRef(0);
  const random = useMemo(() => new SeededCosmeticRandom(cosmeticSeed), [cosmeticSeed]);

  const tmpMat = useMemo(() => new THREE.Matrix4(), []);
  const tmpPos = useMemo(() => new THREE.Vector3(), []);
  const tmpDiamondPos = useMemo(() => new THREE.Vector3(), []);
  const tmpDir = useMemo(() => new THREE.Vector3(), []);
  const tmpQuat = useMemo(() => new THREE.Quaternion(), []);
  const tmpScale = useMemo(() => new THREE.Vector3(), []);
  const tmpCol = useMemo(() => new THREE.Color(), []);
  const zeroMat = useMemo(() => new THREE.Matrix4().makeScale(0, 0, 0), []);

  useLayoutEffect(() => {
    for (const ref of [outerRef, coreRef, ringRef, diamondRef]) {
      const m = ref.current;
      if (!m) continue;
      for (let i = 0; i < m.count; i++) {
        m.setMatrixAt(i, zeroMat);
        m.setColorAt(i, tmpCol.setHex(0xffffff));
      }
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    if (sparksRef.current) {
      for (let i = 0; i < SPARK_COUNT; i++) {
        sparksRef.current.setMatrixAt(i, zeroMat);
        sparksRef.current.setColorAt(i, tmpCol.setHex(0xfbbf24));
      }
      sparksRef.current.instanceMatrix.needsUpdate = true;
      if (sparksRef.current.instanceColor) sparksRef.current.instanceColor.needsUpdate = true;
    }
  }, [tmpCol, zeroMat]);

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const outer = outerRef.current;
    const core = coreRef.current;
    const ring = ringRef.current;
    const diamond = diamondRef.current;
    const sparkMesh = sparksRef.current;
    const v = vehicleRef.current;
    if (!outer || !core || !ring || !diamond || !sparkMesh) return;

    const tClock = state.clock.elapsedTime;
    let slot = 0;
    let diamondSlot = 0;

    if (v?.body) {
      const shipVel = v.currLinVel;
      for (const propRef of v.propellersInfo.values()) {
        if (slot >= MAX_NOZZLES) break;
        const p = propRef.current;
        if (!p || p.enable === false) continue;

        const isBooster = boosterNames
          ? boosterNames.has(p.name ?? '')
          : p.propellerModelUpdate === false || (p.torqueRatio ?? 0) === 0;

        // Read world-space telemetry from ecctrl; if asleep/frame-0 before first mixer tick, reconstruct from thrustPos/Dir
        if (p.worldThrustDir.lengthSq() > 0.25) {
          tmpDir.copy(p.worldThrustDir).normalize();
          tmpPos.copy(p.worldThrustPos);
        } else if (p.thrustDir.lengthSq() > 0.25) {
          tmpDir.copy(p.thrustDir).applyQuaternion(v.currQuat).normalize();
          tmpPos.copy(p.thrustPos).applyQuaternion(v.currQuat).add(v.currPos);
        } else {
          continue;
        }

        // Align local +Y with thrustDir so local -Y points down the exhaust stream!
        tmpQuat.setFromUnitVectors(UP, tmpDir);
        const maxT = p.maxThrust ?? 1000;
        const thr = p.finalThrottle;
        const isMaxBoost = thr > 1.02;
        const flicker = 0.92 + 0.08 * Math.sin(tClock * 58 + slot * 3.7);

        // Scale nozzle visual radius from thrust class (RCS ~ 0.07m, Tactical ~ 0.18m, Main Rocket/Jet ~ 0.34m)
        const baseRadius = isBooster
          ? THREE.MathUtils.clamp(Math.sqrt(maxT / 32000) * 0.42, 0.065, 0.42)
          : THREE.MathUtils.clamp(Math.sqrt(maxT / 24000) * 0.55, 0.16, 0.65);

        if (!isBooster) {
          // Spinning rotor / propeller: subtle rotor wash ring when throttled up, no rocket flame!
          const washAlpha = THREE.MathUtils.clamp(thr, 0, 1.4);
          if (washAlpha > 0.05) {
            const rScale = baseRadius * (1.2 + washAlpha * 0.45) * flicker;
            tmpScale.set(rScale, rScale * 0.25, rScale);
            ring.setMatrixAt(slot, tmpMat.compose(tmpPos, tmpQuat, tmpScale));
            ring.setColorAt(slot, tmpCol.setHex(isMaxBoost ? 0x38bdf8 : 0x94a3b8));
          } else {
            ring.setMatrixAt(slot, zeroMat);
          }
          outer.setMatrixAt(slot, zeroMat);
          core.setMatrixAt(slot, zeroMat);
          sparkEmission[slot] = 0;
          slot++;
          continue;
        }

        // Booster / Jet / Rocket / RCS Nozzle:
        // 1. AMBIENT REGIME (always-on pilot glow ring at nozzle exit, zero physics thrust when thr===0!)
        const shimmer = 0.88 + 0.12 * Math.sin(tClock * 14 + slot * 1.9);
        const ringR = baseRadius * (thr > 0.02 ? 1.05 : 0.78 * shimmer);
        tmpPos.addScaledVector(tmpDir, nozzleExitOffsets?.get(p.name ?? '') ?? -baseRadius * 0.85);
        tmpScale.set(ringR, ringR, ringR);
        ring.setMatrixAt(slot, tmpMat.compose(tmpPos, tmpQuat, tmpScale));
        ring.setColorAt(
          slot,
          tmpCol.setHex(isMaxBoost ? 0x38bdf8 : thr > 0.02 ? 0xfbbf24 : 0xf97316)
        );

        if (thr <= 0.01) {
          // Pure ambient idle: tiny pilot core ember inside bell, zero outer plume
          sparkEmission[slot] = 0;
          tmpScale.set(baseRadius * 0.45, baseRadius * 0.55 * shimmer, baseRadius * 0.45);
          core.setMatrixAt(slot, tmpMat.compose(tmpPos, tmpQuat, tmpScale));
          core.setColorAt(slot, tmpCol.setHex(0xea580c));
          outer.setMatrixAt(slot, zeroMat);
        } else {
          // 2. ON & MAX (AFTERBURNER) REGIMES
          const plumeLen =
            baseRadius *
            (2.8 + Math.min(2.2, thr) * (isMaxBoost ? 6.4 : 4.2)) *
            flicker;
          const outerW = baseRadius * (0.95 + Math.min(1.6, thr) * 0.42) * flicker;

          tmpScale.set(outerW, plumeLen, outerW);
          outer.setMatrixAt(slot, tmpMat.compose(tmpPos, tmpQuat, tmpScale));
          outer.setColorAt(slot, tmpCol.setHex(isMaxBoost ? 0x38bdf8 : 0xf97316));

          tmpScale.set(outerW * 0.52, plumeLen * 0.68, outerW * 0.52);
          core.setMatrixAt(slot, tmpMat.compose(tmpPos, tmpQuat, tmpScale));
          core.setColorAt(slot, tmpCol.setHex(isMaxBoost ? 0xf0f9ff : 0xfef08a));

          // Mach shock diamonds during high throttle / MAX boost!
          if (thr > 0.65 && diamondSlot + 2 < MAX_NOZZLES * 2) {
            const dCount = isMaxBoost ? 3 : 1;
            for (let d = 0; d < dCount && diamondSlot < MAX_NOZZLES * 2; d++) {
              const dist = plumeLen * (0.24 + d * 0.22);
              tmpDiamondPos.copy(tmpPos).addScaledVector(tmpDir, -dist);
              const dR = outerW * (0.34 - d * 0.06) * flicker;
              tmpScale.set(dR, dR * 1.9, dR);
              diamond.setMatrixAt(diamondSlot, tmpMat.compose(tmpDiamondPos, tmpQuat, tmpScale));
              diamond.setColorAt(diamondSlot, tmpCol.setHex(isMaxBoost ? 0x7dd3fc : 0xfde047));
              diamondSlot++;
            }
          }

          // Rate-based deterministic sparks; the cosmetic stream never feeds physics.
          const emission = advanceSparkEmission(
            sparkEmission[slot],
            dt,
            sparkRatePerSecond(thr, isMaxBoost)
          );
          sparkEmission[slot] = emission.accumulator;
          for (let e = 0; e < emission.emitted; e++) {
            const sp = sparks[sparkCursor.current];
            sparkCursor.current = (sparkCursor.current + 1) % SPARK_COUNT;
            const ejectSpd = (isMaxBoost ? 34 : 18) * (0.75 + random.next() * 0.5);
            const spread = baseRadius * (isMaxBoost ? 2.6 : 1.8);
            sp.maxLife = isMaxBoost ? 0.28 : 0.22;
            sp.alive = sp.maxLife;
            sp.px = tmpPos.x + (random.next() - 0.5) * baseRadius;
            sp.py = tmpPos.y + (random.next() - 0.5) * baseRadius;
            sp.pz = tmpPos.z + (random.next() - 0.5) * baseRadius;
            sp.vx = shipVel.x - tmpDir.x * ejectSpd + (random.next() - 0.5) * spread * 8;
            sp.vy = shipVel.y - tmpDir.y * ejectSpd + (random.next() - 0.5) * spread * 8;
            sp.vz = shipVel.z - tmpDir.z * ejectSpd + (random.next() - 0.5) * spread * 8;
            sp.size = baseRadius * (isMaxBoost ? 0.28 : 0.2);
            sp.boost = isMaxBoost;
          }
        }
        slot++;
      }
    }

    for (let i = slot; i < MAX_NOZZLES; i++) {
      outer.setMatrixAt(i, zeroMat);
      core.setMatrixAt(i, zeroMat);
      ring.setMatrixAt(i, zeroMat);
    }
    for (let i = diamondSlot; i < MAX_NOZZLES * 2; i++) {
      diamond.setMatrixAt(i, zeroMat);
    }

    // Fixed 120 Hz cosmetic integration with bounded catch-up.
    sparkIntegration.current = advanceSparkIntegration(
      sparks,
      sparkIntegration.current,
      dt,
      SPARK_FIXED_DT
    );

    const idQuat = tmpQuat.identity();
    for (let i = 0; i < SPARK_COUNT; i++) {
      const sp = sparks[i];
      if (sp.alive <= 0) {
        sparkMesh.setMatrixAt(i, zeroMat);
        continue;
      }
      const lifeRatio = Math.max(0, sp.alive / sp.maxLife);
      const s = sp.size * lifeRatio;
      tmpPos.set(sp.px, sp.py, sp.pz);
      tmpScale.set(s, s, s);
      sparkMesh.setMatrixAt(i, tmpMat.compose(tmpPos, idQuat, tmpScale));
      sparkMesh.setColorAt(
        i,
        tmpCol.setHex(sp.boost ? (lifeRatio > 0.5 ? 0xe0f2fe : 0x38bdf8) : lifeRatio > 0.5 ? 0xfef08a : 0xf97316)
      );
    }

    outer.instanceMatrix.needsUpdate = true;
    core.instanceMatrix.needsUpdate = true;
    ring.instanceMatrix.needsUpdate = true;
    diamond.instanceMatrix.needsUpdate = true;
    sparkMesh.instanceMatrix.needsUpdate = true;
    if (outer.instanceColor) outer.instanceColor.needsUpdate = true;
    if (core.instanceColor) core.instanceColor.needsUpdate = true;
    if (ring.instanceColor) ring.instanceColor.needsUpdate = true;
    if (diamond.instanceColor) diamond.instanceColor.needsUpdate = true;
    if (sparkMesh.instanceColor) sparkMesh.instanceColor.needsUpdate = true;
  });

  return (
    <group name="ViewerThrusterPlumeEmitter">
      <instancedMesh name="ThrusterPlumeOuter" ref={outerRef} args={[coneGeo, outerMat, MAX_NOZZLES]} frustumCulled={false} renderOrder={8} />
      <instancedMesh name="ThrusterPlumeCore" ref={coreRef} args={[coneGeo, coreMat, MAX_NOZZLES]} frustumCulled={false} renderOrder={9} />
      <instancedMesh name="ThrusterPlumeRing" ref={ringRef} args={[ringGeo, ringMat, MAX_NOZZLES]} frustumCulled={false} renderOrder={9} />
      <instancedMesh name="ThrusterShockDiamonds" ref={diamondRef} args={[diamondGeo, diamondMat, MAX_NOZZLES * 2]} frustumCulled={false} renderOrder={10} />
      <instancedMesh name="ThrusterSparkInstances" ref={sparksRef} args={[sparkGeo, sparkMat, SPARK_COUNT]} frustumCulled={false} renderOrder={10} />
    </group>
  );
};
