import React, { use, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { KeyboardControls, Stars, useKeyboardControls, type KeyboardControlsEntry } from '@react-three/drei';
import { damp3 } from 'maath/easing';
import { BallCollider, RigidBody, useRapier } from '@react-three/rapier';
import type { EcctrlVehicleHandle } from '@pinkaphant/ecctrl/vehicle';
import type { EcctrlUserDataType } from '@pinkaphant/ecctrl';
import {
  cloneKhrBundle,
  closedTargetForLimits,
  computeLumpedMassProps,
  openTargetForLimits,
  type KhrFlightConfig,
} from 'station-khr3';
import { PhysicsWorld, useKhrGlb } from 'station-khr3/react';
import { KhrVehicle, type KhrVehicleJointsHandle } from 'station-khr3/vehicle';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';
import type { FlightEnvironmentMode } from '../engine/vehicleSpecs';
import { applyRgb555ShaderToScene, syncRgb555DitherStyle } from '../engine/cad/cadMaterials';
import { exportVehicleGlb } from '../engine/glbExporter';
import {
  buildFlightMovement,
  GROUND_RESET_MOVEMENT,
  touchFlightInput,
  type FlightControlMode,
  type FlightKeyControl,
  type TestPadButton,
} from '../engine/flightControls';
import { createFlightAcceptanceSnapshot, type FlightAcceptanceSnapshot } from '../engine/flightAcceptance';
import { measureNozzleExitOffsets } from '../engine/nozzleGeometry';
import {
  createHelicopterFlightState,
  installSingleMainRotorMixerPolicy,
  isSingleMainRotorPolicyInstalled,
  stepSingleMainRotorHelicopter,
} from '../engine/singleMainRotorMixer';
import { TestPadObstacles } from './TestPadObstacles';
import { ThrusterPlumeEmitter } from './ThrusterPlumeEmitter';

export type { FlightKeyControl, TestPadButton } from '../engine/flightControls';
export type TestPadControl =
  | 'forward'
  | 'backward'
  | 'leftward'
  | 'rightward'
  | 'pitchUp'
  | 'pitchDown'
  | 'rollLeft'
  | 'rollRight'
  | 'ascend'
  | Record<never, never>
  | TestPadButton;

export const testPadKeyMap: KeyboardControlsEntry<FlightKeyControl>[] = [
  { name: 'w', keys: ['KeyW'] },
  { name: 's', keys: ['KeyS'] },
  { name: 'a', keys: ['KeyA'] },
  { name: 'd', keys: ['KeyD'] },
  { name: 'q', keys: ['KeyQ'] },
  { name: 'e', keys: ['KeyE'] },
  { name: 'up', keys: ['ArrowUp'] },
  { name: 'down', keys: ['ArrowDown'] },
  { name: 'left', keys: ['ArrowLeft'] },
  { name: 'right', keys: ['ArrowRight'] },
  { name: 'space', keys: ['Space'] },
  { name: 'shift', keys: ['ShiftLeft', 'ShiftRight'] },
  { name: 'c', keys: ['KeyC', 'ControlLeft'] },
];

export interface TestPadSceneLayerProps {
  rig: BuiltVehicleRig;
  envMode: FlightEnvironmentMode;
  ditherStyle?: boolean;
  tailRotorOut: boolean;
  doorsOpen: boolean;
  fireSlugNonce: number;
  resetNonce: number;
  telemetryRef: React.RefObject<HTMLSpanElement | null>;
}

const rigUrls = new WeakMap<BuiltVehicleRig, Promise<string>>();
function rigGlbUrl(rig: BuiltVehicleRig): Promise<string> {
  let url = rigUrls.get(rig);
  if (!url) {
    url = exportVehicleGlb(rig).then(({ buffer, validation }) => {
      if (!validation.valid) throw new Error(`Cannot test invalid flight export: ${validation.errors.join(' · ')}`);
      return URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
    });
    rigUrls.set(rig, url);
    const origDispose = rig.dispose;
    rig.dispose = () => {
      url!.then((u) => URL.revokeObjectURL(u)).catch(() => {});
      rigUrls.delete(rig);
      origDispose();
    };
  }
  return url;
}

type FiredSlug = { id: number; pos: [number, number, number]; vel: [number, number, number] };
type FlightTestWindow = Window & {
  __khrFlightTest?: {
    setFlapTarget: (angle: number) => void;
    resetBody: () => void;
    resetGround: (height?: number) => void;
    setPropulsionEnabled: (enabled: boolean) => void;
    centerMassAtBodyOriginForDiagnostics: () => void;
    snapshot: () => FlightAcceptanceSnapshot | null;
  };
};
const camPrev = new THREE.Vector3(), camNext = new THREE.Vector3();
const slugAim = new THREE.Vector3(), slugFrom = new THREE.Vector3(), chassisQuat = new THREE.Quaternion();
const slugPool = 6, slugSpeed = 75;
const slugUserData = { ecctrl: { excludeVehicleRay: true } } satisfies EcctrlUserDataType;
const touchButtonsState: Partial<Record<TestPadButton, boolean>> = { boost: false, brake: false };

function TestPadSim({
  rig,
  envMode,
  ditherStyle = true,
  tailRotorOut,
  doorsOpen,
  fireSlugNonce,
  telemetryRef,
}: Omit<TestPadSceneLayerProps, 'resetNonce'>) {
  const srcBundle = useKhrGlb(use(rigGlbUrl(rig)));
  const bundle = useMemo(() => {
    const cloned = cloneKhrBundle(srcBundle);
    applyRgb555ShaderToScene(cloned.scene, true);
    return cloned;
  }, [srcBundle]);
  useEffect(() => {
    syncRgb555DitherStyle(bundle.scene, ditherStyle);
  }, [bundle, ditherStyle]);
  const chassisCom = useMemo(
    () => computeLumpedMassProps(bundle.bodies.filter((part) => !part.isKinematic && part.joint === null))?.com ?? [0, 0, 0],
    [bundle]
  );
  const { camera, controls, scene } = useThree();
  const { world } = useRapier();
  const [, keys] = useKeyboardControls<FlightKeyControl>();
  const vehicle = useRef<EcctrlVehicleHandle>(null);
  const joints = useRef<KhrVehicleJointsHandle>(null);
  const doorsApplied = useRef(false);
  const [firedSlugs, setFiredSlugs] = useState<FiredSlug[]>([]);
  const lastSlugNonceRef = useRef(fireSlugNonce);
  const slugSeqRef = useRef(0);
  const follow = useRef<THREE.Vector3 | null>(null);
  const hudClock = useRef(0);
  const propulsionZeroed = useRef(false);
  const authoredThrust = useRef(new Map<object, number>());
  const authoredEnable = useRef(new Map<object, boolean>());
  const heliStateRef = useRef(createHelicopterFlightState());
  const heliCleanupRef = useRef<(() => void) | null>(null);

  const boosterNames = useMemo(
    () => new Set(rig.thrusters.filter((t) => !t.spinVisual).map((t) => t.name)),
    [rig.thrusters]
  );
  const nozzleExitOffsets = useMemo(
    () => measureNozzleExitOffsets(rig.partsByName, rig.thrusters),
    [rig.partsByName, rig.thrusters]
  );

  // Resolve active control mode: in 0g-vacuum, switch to 6DOF (if RCS/boosters exist) or zero-airDensity FLIGHT!
  const effectiveFlightConfig = useMemo<Partial<KhrFlightConfig> | undefined>(() => {
    if (envMode === '0g-vacuum') {
      return {
        ...bundle.flightTune,
        controlMode: '6DOF',
        airDensity: 0,
        maxPitchRate: bundle.flightTune?.maxPitchRate ?? 3.0,
        maxRollRate: bundle.flightTune?.maxRollRate ?? 3.8,
        maxYawRate: bundle.flightTune?.maxYawRate ?? 2.8,
        rateP: bundle.flightTune?.rateP ?? 5.0,
        baseControlTorque: bundle.flightTune?.baseControlTorque ?? 0.35,
      };
    }
    if (bundle.flightTune) {
      // In 1g-atmo, Starfighter / Jetpack with 6DOF default switches cleanly to atmospheric FLIGHT or VELOCITY
      if (rig.archetype === 'jetpack') return undefined;
      if (rig.archetype === 'starfighter') {
        return { ...bundle.flightTune, controlMode: 'FLIGHT', airDensity: 1.225, baseControlTorque: 0.6 };
      }
      return { ...bundle.flightTune, airDensity: 1.225 };
    }
    return undefined;
  }, [bundle.flightTune, envMode, rig.archetype]);

  const activeMode: FlightControlMode =
    effectiveFlightConfig?.controlMode ?? bundle.droneTune?.controlMode ?? 'VELOCITY';

  useEffect(() => {
    heliStateRef.current = createHelicopterFlightState();
    return () => {
      heliCleanupRef.current?.();
      heliCleanupRef.current = null;
    };
  }, [rig.archetype, bundle]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const testWindow = window as FlightTestWindow;
    const api: NonNullable<FlightTestWindow['__khrFlightTest']> = {
      setFlapTarget: (angle) => {
        joints.current?.setJointTarget('flap_l', angle);
        joints.current?.setJointTarget('flap_r', angle);
      },
      resetBody: () => {
        const v = vehicle.current, j = joints.current, body = v?.body;
        if (!v || !j || !body) return;
        const before = body.translation();
        const targetY = 50 + chassisCom[1];
        body.setTranslation({ x: before.x, y: targetY, z: before.z }, true);
        body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        body.setLinvel({ x: 0, y: 0, z: 40 }, true);
        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        body.setGravityScale(0, false);
        j.shiftBodies(0, targetY - before.y, 0);
        for (const name of j.jointNames) {
          const part = j.getBody(name);
          part?.setLinvel({ x: 0, y: 0, z: 40 }, true);
          part?.setAngvel({ x: 0, y: 0, z: 0 }, true);
          part?.setGravityScale(0, false);
        }
        for (const p of v.propellersInfo.values()) {
          (p.current as { maxThrust?: number }).maxThrust = 0;
          p.current.setThrottle?.(0);
        }
        v.setMovement(GROUND_RESET_MOVEMENT);
      },
      resetGround: (height = 0.65) => {
        const v = vehicle.current, j = joints.current, body = v?.body;
        if (!v || !j || !body || !Number.isFinite(height)) return;
        body.setTranslation({ x: chassisCom[0], y: height + chassisCom[1], z: chassisCom[2] }, true);
        body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        body.setGravityScale(1, true);
        j.syncBodiesToParent();
        for (const name of j.jointNames) {
          const part = j.getBody(name);
          part?.setLinvel({ x: 0, y: 0, z: 0 }, true);
          part?.setAngvel({ x: 0, y: 0, z: 0 }, true);
          part?.setGravityScale(1, true);
        }
        for (const p of v.propellersInfo.values()) p.current.setThrottle?.(0);
        heliStateRef.current = createHelicopterFlightState();
        v.setMovement(GROUND_RESET_MOVEMENT);
      },
      setPropulsionEnabled: (enabled) => {
        const v = vehicle.current;
        if (!v) return;
        propulsionZeroed.current = !enabled;
        for (const p of v.propellersInfo.values()) {
          const info = p.current as { maxThrust?: number; enable?: boolean; setThrottle?: (value: number) => void };
          if (!enabled) {
            if (!authoredThrust.current.has(p.current)) authoredThrust.current.set(p.current, info.maxThrust ?? 0);
            if (!authoredEnable.current.has(p.current)) authoredEnable.current.set(p.current, info.enable !== false);
            info.maxThrust = 0;
            info.enable = false;
          } else {
            const original = authoredThrust.current.get(p.current);
            if (original !== undefined) info.maxThrust = original;
            info.enable = authoredEnable.current.get(p.current) ?? true;
          }
          info.setThrottle?.(0);
        }
        if (enabled) {
          authoredThrust.current.clear();
          authoredEnable.current.clear();
        }
      },
      centerMassAtBodyOriginForDiagnostics: () => {
        const body = vehicle.current?.body;
        if (!body) return;
        body.setAdditionalMassProperties(
          body.mass(), { x: 0, y: 0, z: 0 }, body.principalInertia(), body.principalInertiaLocalFrame(), true,
        );
      },
      snapshot: () => {
        const v = vehicle.current, j = joints.current;
        if (!v?.body || !j) return null;
        return createFlightAcceptanceSnapshot({
          vehicle: v,
          joints: j,
          rig,
          bundle,
          world,
          scene,
          nozzleExitOffsets,
        });
      },
    };
    testWindow.__khrFlightTest = api;
    return () => {
      if (testWindow.__khrFlightTest === api) delete testWindow.__khrFlightTest;
    };
  }, [bundle, chassisCom, nozzleExitOffsets, rig, scene, world]);

  useEffect(() => {
    if (fireSlugNonce <= 0 || fireSlugNonce === lastSlugNonceRef.current) return;
    lastSlugNonceRef.current = fireSlugNonce;
    const v = vehicle.current, j = joints.current;
    if (!v?.body || !j) return;
    const intact = j.jointNames.filter((n) => !j.getJointRuntime(n)?.detached);
    const t = (intact.length ? j.getBody(intact[fireSlugNonce % intact.length]!) : null)?.translation() ?? v.body.translation();
    const q = v.body.rotation();
    slugAim.set(t.x, t.y, t.z);
    slugFrom.set(fireSlugNonce % 2 ? -7.2 : 7.2, 2.2, 5.4).applyQuaternion(chassisQuat.set(q.x, q.y, q.z, q.w)).add(slugAim);
    const vel = slugAim.sub(slugFrom).setLength(slugSpeed);
    const nextId = ++slugSeqRef.current;
    setFiredSlugs((prev) => [
      ...prev.slice(-(slugPool - 1)),
      { id: nextId, pos: [slugFrom.x, slugFrom.y, slugFrom.z], vel: [vel.x, vel.y, vel.z] },
    ]);
  }, [fireSlugNonce]);

  const liveStateRef = useRef({ activeMode, doorsOpen, tailRotorOut });
  liveStateRef.current.activeMode = activeMode;
  liveStateRef.current.doorsOpen = doorsOpen;
  liveStateRef.current.tailRotorOut = tailRotorOut;

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const v = vehicle.current, j = joints.current;
    if (!v?.body || !j) return;
    const live = liveStateRef.current;

    if (propulsionZeroed.current) {
      for (const p of v.propellersInfo.values()) {
        const info = p.current as { maxThrust?: number; enable?: boolean };
        info.maxThrust = 0;
        info.enable = false;
      }
    }

    let grounded = false;
    for (const w of v.wheelsInfo.values()) grounded ||= w.current.rayHit !== null;
    touchButtonsState.boost = touchFlightInput.boost;
    touchButtonsState.brake = touchFlightInput.brake;
    const movement = buildFlightMovement(
      keys(),
      live.activeMode,
      grounded,
      touchFlightInput.right,
      touchButtonsState,
      touchFlightInput.left
    );
    v.setMovement(movement);

    if (rig.archetype === 'helicopter') {
      if (!isSingleMainRotorPolicyInstalled(v) && v.propellersInfo.size >= 1) {
        heliCleanupRef.current?.();
        heliCleanupRef.current = installSingleMainRotorMixerPolicy(v);
      }
      if (isSingleMainRotorPolicyInstalled(v)) {
        stepSingleMainRotorHelicopter({
          vehicle: v,
          joints: j,
          input: movement,
          config: bundle.droneTune,
          grounded,
          dt: world.timestep > 0 ? Math.min(world.timestep, 0.05) : dt,
          state: heliStateRef.current,
          propulsionZeroed: propulsionZeroed.current,
        });
      }
    }

    if (doorsApplied.current !== live.doorsOpen) {
      doorsApplied.current = live.doorsOpen;
      for (const spec of rig.joints) {
        if (spec.kind === 'fixed') continue;
        const target = live.doorsOpen ? openTargetForLimits(spec.limits) : closedTargetForLimits(spec.limits);
        j.setJointTarget(spec.nodeName, target);
      }
    }

    if (!follow.current) {
      const dist = Math.max(...rig.chassisBoxSize, 5.5) * 1.35 + 3.5;
      follow.current = new THREE.Vector3(v.currPos.x, v.currPos.y, v.currPos.z);
      camera.position.set(-dist * 0.24, v.currPos.y + dist * 0.36, v.currPos.z - dist * 1.15);
    }
    camPrev.copy(follow.current);
    damp3(follow.current, camNext.copy(v.currPos), 0.1, rawDt);
    camera.position.add(camPrev.subVectors(follow.current, camPrev));
    const orbit = controls as OrbitControlsImpl | null;
    if (orbit) {
      orbit.target.copy(follow.current);
      orbit.update();
    }

    hudClock.current += dt;
    const hud = telemetryRef.current;
    if (hud && hudClock.current >= 0.08) {
      hudClock.current = 0;
      const spd = v.currLinVel.length();
      const alt = Math.max(0, v.currPos.y);
      let thrustN = 0;
      for (const p of v.propellersInfo.values()) {
        if (p.current.enable !== false) thrustN += (p.current.maxThrust ?? 0) * p.current.finalThrottle;
      }
      const yawDegPerSec = Math.round(THREE.MathUtils.radToDeg(v.currAngVel.y));
      hud.textContent = `${spd.toFixed(1)} m/s · ${alt.toFixed(1)} m · ${(thrustN / 1000).toFixed(1)} kN${live.tailRotorOut ? ` · TAIL OUT ${yawDegPerSec}°/s` : ''}`;
    }
  });

  const spawnY = envMode === '0g-vacuum' ? 2.8 : 0.65;

  const propellerOverrides = useMemo(
    () => (tailRotorOut ? { tail_rotor: { enable: false } } : undefined),
    [tailRotorOut]
  );
  const diagnosticWheelConfig = import.meta.env.DEV
    ? {
        ...(new URLSearchParams(window.location.search).has('noTireFriction')
          ? { lngFrictionEllipseScale: 1e-12, latFrictionEllipseScale: 1e-12 }
          : {}),
        ...(new URLSearchParams(window.location.search).has('raySuspension')
          ? { groundDetection: 'rayCast' as const }
          : {}),
      }
    : undefined;

  return (
    <>
      {envMode === '0g-vacuum' && <Stars radius={160} depth={60} count={2400} factor={4} saturation={0} fade speed={0.5} />}
      <TestPadObstacles envMode={envMode} />
      <KhrVehicle
        ref={vehicle}
        jointsRef={joints}
        bundle={bundle}
        position={[0, spawnY, 0]}
        flightConfig={effectiveFlightConfig}
        propellerOverrides={propellerOverrides}
        wheelConfig={diagnosticWheelConfig}
      />
      {/* Pure Viewer-Layer Exhaust Plume & Spark Emitter reading vehicle.current.propellersInfo */}
      <ThrusterPlumeEmitter vehicleRef={vehicle} boosterNames={boosterNames} nozzleExitOffsets={nozzleExitOffsets} />

      {firedSlugs.map((s) => (
        <RigidBody key={s.id} type="dynamic" colliders={false} ccd position={s.pos} linearVelocity={s.vel} userData={slugUserData}>
          <BallCollider args={[0.22]} mass={95} restitution={0.45} friction={0.4} />
          <mesh castShadow>
            <octahedronGeometry args={[0.24, 1]} />
            <meshStandardMaterial color="#22d3ee" emissive="#06b6d4" emissiveIntensity={2.4} flatShading />
          </mesh>
        </RigidBody>
      ))}
    </>
  );
}

export default function TestPadSceneLayer({ rig, envMode, resetNonce, ...sim }: TestPadSceneLayerProps) {
  const gravity: [number, number, number] = envMode === '0g-vacuum' ? [0, 0, 0] : [0, -9.81, 0];
  return (
    <KeyboardControls map={testPadKeyMap}>
      <PhysicsWorld key={`${rig.root.uuid}_${envMode}_${resetNonce}`} gravity={gravity}>
        <TestPadSim rig={rig} envMode={envMode} {...sim} />
      </PhysicsWorld>
    </KeyboardControls>
  );
}
