import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { damp } from "maath/easing";
import { Ecctrl, type EcctrlHandle } from "@pinkaphant/ecctrl";
import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import { useBeforePhysicsStep, type RapierRigidBody } from "@react-three/rapier";
import { PLAYER_FOOT_TO_CENTER } from "../engine/boarding.js";
import { createCadMaterial, makeChamferBox, makeLathe, type Vec3 } from "../engine/cad/index.js";
import { driveInput } from "../engine/input.js";

const CAPSULE_HALF_HEIGHT = 0.55;
const CAPSULE_RADIUS = 0.28;

export function PlayerController({
  footPosition,
  bodyRef,
}: {
  footPosition: Vec3;
  bodyRef: MutableRefObject<RapierRigidBody | null>;
}) {
  const controller = useRef<EcctrlHandle>(null);
  const leftLegRef = useRef<THREE.Group>(null);
  const rightLegRef = useRef<THREE.Group>(null);
  const leftArmRef = useRef<THREE.Group>(null);
  const rightArmRef = useRef<THREE.Group>(null);
  const gaitRef = useRef({ speed: 0, phase: 0 });
  const movingCmdRef = useRef(0);

  const joystickRef = useRef({ x: 0, y: 0 });
  const movementRef = useRef({
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    run: false,
    jump: false,
    joystick: joystickRef.current,
  });

  const rigAssets = useMemo(() => {
    const torsoGeo = makeChamferBox([0.36, 0.48, 0.22], 0.045);
    const vestGeo = makeChamferBox([0.4, 0.34, 0.26], 0.045);
    const headGeo = makeLathe(
      [
        [0, -0.11],
        [0.095, -0.09],
        [0.115, 0.01],
        [0.105, 0.09],
        [0.05, 0.13],
        [0, 0.135],
      ],
      12,
    );
    const visorGeo = makeChamferBox([0.19, 0.03, 0.12], 0.008);
    const armGeo = makeChamferBox([0.11, 0.42, 0.12], 0.03, { translate: [0, -0.18, 0] });
    const legGeo = makeChamferBox([0.14, 0.52, 0.15], 0.032, { translate: [0, -0.24, 0] });

    const jacketMat = createCadMaterial("mariner-jacket", "#e4edf0", { roughness: 0.68, metalness: 0.05 });
    const vestMat = createCadMaterial("mariner-vest", "#f06038", { roughness: 0.55, metalness: 0.06 });
    const skinMat = createCadMaterial("mariner-skin", "#dfb693", { roughness: 0.65, metalness: 0.02 });
    const trouserMat = createCadMaterial("mariner-trouser", "#1e3742", { roughness: 0.74, metalness: 0.04 });
    const capMat = createCadMaterial("mariner-cap", "#162830", { roughness: 0.6, metalness: 0.12 });

    return {
      torsoGeo,
      vestGeo,
      headGeo,
      visorGeo,
      armGeo,
      legGeo,
      jacketMat,
      vestMat,
      skinMat,
      trouserMat,
      capMat,
    };
  }, []);

  useEffect(
    () => () => {
      bodyRef.current = null;
      rigAssets.torsoGeo.dispose();
      rigAssets.vestGeo.dispose();
      rigAssets.headGeo.dispose();
      rigAssets.visorGeo.dispose();
      rigAssets.armGeo.dispose();
      rigAssets.legGeo.dispose();
      rigAssets.jacketMat.dispose();
      rigAssets.vestMat.dispose();
      rigAssets.skinMat.dispose();
      rigAssets.trouserMat.dispose();
      rigAssets.capMat.dispose();
    },
    [bodyRef, rigAssets],
  );

  useBeforePhysicsStep(() => {
    if (!controller.current?.body) return;
    bodyRef.current = controller.current.body;
    const touchJoy = useJoystickStore.getState().joysticks.default;
    const touchBtns = useButtonStore.getState().buttons;
    const joyActive = Boolean(touchJoy?.active);

    const movement = movementRef.current;
    joystickRef.current.x = joyActive && touchJoy ? touchJoy.x : 0;
    joystickRef.current.y = joyActive && touchJoy ? touchJoy.y : 0;
    movement.forward = driveInput.throttle > 0;
    movement.backward = driveInput.throttle < 0;
    movement.leftward = driveInput.steer > 0;
    movement.rightward = driveInput.steer < 0;
    movement.run = Boolean(driveInput.boost || touchBtns.boost);
    movement.jump = Boolean(driveInput.brake || touchBtns.brake);
    controller.current.setMovement(movement);

    const kbMag = Math.hypot(driveInput.throttle, driveInput.steer);
    const joyMag = Math.hypot(joystickRef.current.x, joystickRef.current.y);
    movingCmdRef.current = Math.min(1, Math.max(kbMag, joyMag)) * (movement.run ? 1.45 : 1);
  });

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const gait = gaitRef.current;
    damp(gait, "speed", movingCmdRef.current, 0.11, dt);
    if (gait.speed > 0.02) {
      gait.phase = (gait.phase + dt * (5.2 + gait.speed * 4.2)) % (Math.PI * 2);
    }
    const swing = Math.sin(gait.phase) * Math.min(0.68, gait.speed * 0.56);
    if (leftLegRef.current) leftLegRef.current.rotation.x = swing;
    if (rightLegRef.current) rightLegRef.current.rotation.x = -swing;
    if (leftArmRef.current) leftArmRef.current.rotation.x = -swing * 0.78;
    if (rightArmRef.current) rightArmRef.current.rotation.x = swing * 0.78;
  });

  const center: Vec3 = [footPosition[0], footPosition[1] + PLAYER_FOOT_TO_CENTER, footPosition[2]];
  return (
    <Ecctrl
      ref={controller}
      position={center}
      capsuleHalfHeight={CAPSULE_HALF_HEIGHT}
      capsuleRadius={CAPSULE_RADIUS}
      floatHeight={0.08}
      rayOriginOffest={-CAPSULE_HALF_HEIGHT}
      rayLength={CAPSULE_RADIUS + 0.65}
      rayHitForgiveness={0.18}
      springK={95}
      dampingC={10}
      enableToggleRun={false}
      maxWalkVel={2.2}
      maxRunVel={4.2}
      jumpVel={4.5}
      slopeMaxAngle={Math.PI / 3}
      followPlatform
      applyCounterMass
      applyCounterMoveImp
      counterMoveImpFactor={0.35}
      applyCounterJumpImp
      counterJumpImpFactor={0.45}
    >
      <group position={[0, -0.26, 0]}>
        <mesh geometry={rigAssets.torsoGeo} material={rigAssets.jacketMat} position={[0, 0.14, 0]} castShadow />
        <mesh geometry={rigAssets.vestGeo} material={rigAssets.vestMat} position={[0, 0.18, 0]} castShadow />
        <mesh geometry={rigAssets.headGeo} material={rigAssets.skinMat} position={[0, 0.54, 0]} castShadow />
        <mesh geometry={rigAssets.visorGeo} material={rigAssets.capMat} position={[0, 0.62, 0.07]} castShadow />
        <group ref={leftArmRef} position={[-0.255, 0.33, 0]}>
          <mesh geometry={rigAssets.armGeo} material={rigAssets.jacketMat} castShadow />
        </group>
        <group ref={rightArmRef} position={[0.255, 0.33, 0]}>
          <mesh geometry={rigAssets.armGeo} material={rigAssets.jacketMat} castShadow />
        </group>
        <group ref={leftLegRef} position={[-0.1, -0.1, 0]}>
          <mesh geometry={rigAssets.legGeo} material={rigAssets.trouserMat} castShadow />
        </group>
        <group ref={rightLegRef} position={[0.1, -0.1, 0]}>
          <mesh geometry={rigAssets.legGeo} material={rigAssets.trouserMat} castShadow />
        </group>
      </group>
    </Ecctrl>
  );
}
