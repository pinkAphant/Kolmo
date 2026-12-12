import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { Ecctrl, type EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { buildExplorerSuitGroup } from "../core/mathCar";
import type { WeaponArchetypeId } from "./launchers/armory/types/physicsSchema";
import { KolmoLauncherSlot } from "./launchers/KolmoLauncherSlot";
import type { Vec3Tuple } from "./sceneLoader";

export type KolmoPilotMode = "foot" | "vehicle";

export interface KolmoPlayerTelemetry {
  mode: KolmoPilotMode;
  canBoard: boolean;
  speedKmh: number;
  engineRpm: number;
  gearIndex: number;
  groundedWheels: number;
  totalWheels: number;
}

export interface KolmoPlayerProps {
  readonly spawnPosition?: Vec3Tuple;
  readonly vehicleRef?: React.RefObject<EcctrlVehicleHandle | null>;
  /** Optional custom humanoid / VRM-exported `.glb` visual root (unit `[1,1,1]` SI scale). */
  readonly avatarScene?: THREE.Object3D | null;
  /** Optional `khr3-launchers` archetype mounted directly onto the player's right-hand tool slot. */
  readonly equippedLauncher?: WeaponArchetypeId | null;
  /** Maximum distance (m) from vehicle center to enter with [E]. */
  readonly boardRadius?: number;
  /** Local-space exit offset (m) beside the driver door when exiting the vehicle. */
  readonly exitOffset?: Vec3Tuple;
  readonly onModeChange?: (mode: KolmoPilotMode) => void;
  /** Optional imperative telemetry callback invoked inside `useFrame` with a reused scratch object (zero allocations). */
  readonly onTelemetry?: (telemetry: Readonly<KolmoPlayerTelemetry>) => void;
}

interface KeyState {
  forward: boolean;
  backward: boolean;
  leftward: boolean;
  rightward: boolean;
  jump: boolean;
  run: boolean;
}

interface OrbitState {
  dragging: boolean;
  lastX: number;
  lastY: number;
  yaw: number;
  pitch: number;
  distance: number;
  initialized: boolean;
}

const _camTarget = new THREE.Vector3();
const _camGoalPos = new THREE.Vector3();
const _carFwd = new THREE.Vector3();
const _exitLocal = new THREE.Vector3();
const _exitWorld = new THREE.Vector3();
const _velVec = new THREE.Vector3();

const FOOT_CAPSULE_HALF_HEIGHT = 0.35;
const FOOT_CAPSULE_RADIUS = 0.3;
const FOOT_FLOAT_HEIGHT = 0.25;
const FOOT_GROUND_OFFSET_Y = -(FOOT_CAPSULE_HALF_HEIGHT + FOOT_CAPSULE_RADIUS + FOOT_FLOAT_HEIGHT);

/**
 * Playable SI character controller built directly on `@pinkaphant/ecctrl`'s `<Ecctrl>`.
 * Uses only documented Ecctrl handle methods (`setMovement`, `resetMovement`, `wheelsInfo`)
 * and lets the player walk up to a `<KolmoVehicle>`, press `[E]` to enter/exit, and drive.
 */
export function KolmoPlayer({
  spawnPosition = [3.0, 0.92, -0.4],
  vehicleRef,
  avatarScene = null,
  equippedLauncher = null,
  boardRadius = 4.4,
  exitOffset = [2.2, 0.92, 0.15],
  onModeChange,
  onTelemetry,
}: KolmoPlayerProps): React.JSX.Element {
  const { camera, gl } = useThree();
  const ecctrlRef = useRef<EcctrlHandle | null>(null);

  const [mode, setMode] = useState<KolmoPilotMode>("foot");
  const [footSpawn, setFootSpawn] = useState<Vec3Tuple>(spawnPosition);
  const modeRef = useRef<KolmoPilotMode>("foot");
  modeRef.current = mode;

  const keysRef = useRef<KeyState>({
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    jump: false,
    run: false,
  });

  const orbitRef = useRef<OrbitState>({
    dragging: false,
    lastX: 0,
    lastY: 0,
    yaw: Math.PI, // Look toward +Z (down the proving-ground runway)
    pitch: 0.28,
    distance: 5.4,
    initialized: false,
  });

  const telemetryScratchRef = useRef<KolmoPlayerTelemetry>({
    mode: "foot",
    canBoard: false,
    speedKmh: 0,
    engineRpm: 0,
    gearIndex: 1,
    groundedWheels: 0,
    totalWheels: 0,
  });

  const characterSuit = useMemo(() => {
    const built = buildExplorerSuitGroup("#38bdf8");
    // Place boots flush on ground plane: -(capsuleHalfHeight + capsuleRadius + floatHeight)
    built.group.position.set(0, FOOT_GROUND_OFFSET_Y, 0);
    return built;
  }, []);

  // Compute exact foot-grounding Y offset for any dropped VRM / humanoid .glb at [1,1,1] SI scale
  const avatarGroundY = useMemo(() => {
    if (!avatarScene) return FOOT_GROUND_OFFSET_Y;
    avatarScene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(avatarScene);
    if (box.isEmpty() || !Number.isFinite(box.min.y)) return FOOT_GROUND_OFFSET_Y;
    return FOOT_GROUND_OFFSET_Y - box.min.y;
  }, [avatarScene]);

  const activeSuitRef = useRef<typeof characterSuit | null>(null);
  useEffect(() => {
    activeSuitRef.current = characterSuit;
    return () => {
      if (activeSuitRef.current === characterSuit) {
        activeSuitRef.current = null;
      }
      queueMicrotask(() => {
        if (activeSuitRef.current !== characterSuit) {
          characterSuit.dispose();
        }
      });
    };
  }, [characterSuit]);

  // Imperative pointer-drag orbit & wheel zoom on the WebGL canvas
  useEffect(() => {
    const dom = gl.domElement;
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 2) return;
      orbitRef.current.dragging = true;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
    };
    const onPointerMove = (e: PointerEvent) => {
      const o = orbitRef.current;
      if (!o.dragging) return;
      const dx = e.clientX - o.lastX;
      const dy = e.clientY - o.lastY;
      o.lastX = e.clientX;
      o.lastY = e.clientY;
      o.yaw -= dx * 0.0055;
      o.pitch = Math.max(0.08, Math.min(1.18, o.pitch + dy * 0.0045));
    };
    const onPointerUp = () => {
      orbitRef.current.dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      const o = orbitRef.current;
      o.distance = Math.max(3.0, Math.min(16.0, o.distance + e.deltaY * 0.005));
    };
    dom.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    dom.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      dom.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      dom.removeEventListener("wheel", onWheel);
    };
  }, [gl]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      const k = keysRef.current;
      switch (e.code) {
        case "KeyW":
        case "ArrowUp":
          k.forward = true;
          break;
        case "KeyS":
        case "ArrowDown":
          k.backward = true;
          break;
        case "KeyA":
        case "ArrowLeft":
          k.leftward = true;
          break;
        case "KeyD":
        case "ArrowRight":
          k.rightward = true;
          break;
        case "Space":
          k.jump = true;
          break;
        case "ShiftLeft":
        case "ShiftRight":
          k.run = true;
          break;
        case "KeyE": {
          if (e.repeat) break;
          const veh = vehicleRef?.current;
          if (!veh) break;

          if (modeRef.current === "foot") {
            const player = ecctrlRef.current;
            if (!player) break;
            const dist = player.currPos.distanceTo(veh.currPos);
            if (dist <= boardRadius) {
              player.resetMovement();
              modeRef.current = "vehicle";
              setMode("vehicle");
              onModeChange?.("vehicle");
            }
          } else {
            veh.resetMovement();
            _exitLocal.set(exitOffset[0], exitOffset[1], exitOffset[2]);
            _exitWorld.copy(_exitLocal).applyQuaternion(veh.currQuat).add(veh.currPos);
            if (_exitWorld.y < 1.0) _exitWorld.y = 1.0;
            setFootSpawn([_exitWorld.x, _exitWorld.y, _exitWorld.z]);
            modeRef.current = "foot";
            setMode("foot");
            onModeChange?.("foot");
          }
          break;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const k = keysRef.current;
      switch (e.code) {
        case "KeyW":
        case "ArrowUp":
          k.forward = false;
          break;
        case "KeyS":
        case "ArrowDown":
          k.backward = false;
          break;
        case "KeyA":
        case "ArrowLeft":
          k.leftward = false;
          break;
        case "KeyD":
        case "ArrowRight":
          k.rightward = false;
          break;
        case "Space":
          k.jump = false;
          break;
        case "ShiftLeft":
        case "ShiftRight":
          k.run = false;
          break;
      }
    };

    const onBlur = () => {
      const k = keysRef.current;
      k.forward = false;
      k.backward = false;
      k.leftward = false;
      k.rightward = false;
      k.jump = false;
      k.run = false;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [vehicleRef, boardRadius, exitOffset, onModeChange]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
    const k = keysRef.current;
    const o = orbitRef.current;
    const veh = vehicleRef?.current ?? null;
    const player = ecctrlRef.current;
    const tel = telemetryScratchRef.current;

    if (modeRef.current === "vehicle" && veh) {
      // Drive directly via EcctrlVehicle's documented setMovement API
      veh.setMovement({
        forward: k.forward,
        backward: k.backward,
        steerLeft: k.leftward,
        steerRight: k.rightward,
        brake: k.jump,
        boost: k.run,
      });

      _camTarget.copy(veh.currPos);
      _camTarget.y += 1.15;

      // Smooth chase behind vehicle +Z forward axis unless user is actively dragging
      if (!o.dragging) {
        _carFwd.set(0, 0, 1).applyQuaternion(veh.currQuat);
        const carBehindYaw = Math.atan2(-_carFwd.x, -_carFwd.z);
        let deltaYaw = carBehindYaw - o.yaw;
        while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
        while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
        o.yaw += deltaYaw * (1 - Math.exp(-4.2 * dt));
      }

      const dist = Math.max(o.distance, 6.4);
      const horiz = dist * Math.cos(o.pitch);
      _camGoalPos.set(
        _camTarget.x + Math.sin(o.yaw) * horiz,
        Math.max(_camTarget.y + dist * Math.sin(o.pitch), 1.0),
        _camTarget.z + Math.cos(o.yaw) * horiz,
      );

      camera.position.lerp(_camGoalPos, 1 - Math.exp(-9.0 * dt));
      camera.lookAt(_camTarget);

      let grounded = 0;
      const total = veh.wheelsInfo.size;
      for (const wRef of veh.wheelsInfo.values()) {
        if (wRef.current?.rayHit) grounded += 1;
      }

      tel.mode = "vehicle";
      tel.canBoard = false;
      tel.speedKmh = _velVec.copy(veh.currLinVel).length() * 3.6;
      tel.engineRpm = veh.engineRPM;
      tel.gearIndex = veh.gearIndex;
      tel.groundedWheels = grounded;
      tel.totalWheels = total;
      onTelemetry?.(tel);
      return;
    }

    // Foot mode: park vehicle gently and drive <Ecctrl> natively
    if (veh) {
      veh.setMovement({
        forward: false,
        backward: false,
        steerLeft: false,
        steerRight: false,
        brake: true,
        boost: false,
      });
    }

    if (player) {
      player.setMovement({
        forward: k.forward,
        backward: k.backward,
        leftward: k.leftward,
        rightward: k.rightward,
        run: k.run,
        jump: k.jump,
      });

      _camTarget.copy(player.currPos);
      _camTarget.y += 0.95;

      const horiz = o.distance * Math.cos(o.pitch);
      _camGoalPos.set(
        _camTarget.x + Math.sin(o.yaw) * horiz,
        Math.max(_camTarget.y + o.distance * Math.sin(o.pitch), 0.7),
        _camTarget.z + Math.cos(o.yaw) * horiz,
      );

      if (!o.initialized) {
        o.initialized = true;
        camera.position.copy(_camGoalPos);
      } else {
        camera.position.lerp(_camGoalPos, 1 - Math.exp(-12.0 * dt));
      }
      camera.lookAt(_camTarget);

      tel.mode = "foot";
      tel.canBoard = veh !== null && player.currPos.distanceTo(veh.currPos) <= boardRadius;
      tel.speedKmh = _velVec.copy(player.currLinVel).length() * 3.6;
      tel.engineRpm = 0;
      tel.gearIndex = 0;
      tel.groundedWheels = 0;
      tel.totalWheels = veh?.wheelsInfo.size ?? 0;
      onTelemetry?.(tel);
    }
  });

  if (mode !== "foot") return <></>;

  return (
    <Ecctrl
      ref={ecctrlRef}
      position={footSpawn}
      capsuleHalfHeight={FOOT_CAPSULE_HALF_HEIGHT}
      capsuleRadius={FOOT_CAPSULE_RADIUS}
      floatHeight={FOOT_FLOAT_HEIGHT}
      density={150}
      springK={5000}
      dampingC={650}
      autoBalanceSpringK={40}
      autoBalanceDampingC={2.5}
      autoBalanceSpringOnY={6}
      autoBalanceDampingOnY={0.6}
      maxWalkVel={4.6}
      maxRunVel={8.2}
      jumpVel={5.4}
    >
      {avatarScene ? (
        <group position={[0, avatarGroundY, 0]}>
          <primitive object={avatarScene} dispose={null} />
        </group>
      ) : (
        <primitive object={characterSuit.group} dispose={null} />
      )}
      {equippedLauncher && <KolmoLauncherSlot archetypeId={equippedLauncher} />}
    </Ecctrl>
  );
}
