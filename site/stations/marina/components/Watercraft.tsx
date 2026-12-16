import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { Bvh } from "@react-three/drei";
import { damp } from "maath/easing";
import { ConvexHullCollider, CuboidCollider, TrimeshCollider, useAfterPhysicsStep, useBeforePhysicsStep, type RapierRigidBody } from "@react-three/rapier";
import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import { EcctrlVehicle, ThrustPropeller, type EcctrlVehicleHandle, type VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import type { PhysicsClock } from "@pinkaphant/kolmo/water/react";
import type { WaterSurface } from "@pinkaphant/kolmo/water";
import { driveInput } from "../engine/input.js";
import { stepHydrodynamicRudders } from "../engine/hydroRudder.js";
import { physicsReplay, type ReplaySample } from "../engine/replay.js";
import { pushTelemetryToDom } from "../engine/signals.js";
import { onMarinaCommand, onMarinaDrop, onReplayControl, resetTelemetry, telemetry, type ControlMode } from "../engine/telemetry.js";
import {
  buildRigSolver,
  initialVesselPosition,
  readBodyPose,
  sampleNozzleSubmersions,
  transformedDraft,
  WATER_DT,
  WATER_GRAVITY,
  type MutableVesselPose,
} from "../engine/vesselPhysics.js";
import { applyAssemblyExplodeFactor } from "../engine/vessels/assembly.js";
import { applyVesselFinishMode } from "../engine/vessels/materials.js";
import { convexGeometry } from "../engine/vessels/primitives.js";
import type { VesselFinishMode, VesselPart, VesselRig } from "../engine/vessels/types.js";

interface ColliderData {
  vertices: Float32Array;
  indices: Uint32Array;
}

function colliderData(part: VesselPart): ColliderData {
  part.mesh.updateMatrix();
  const positions = part.mesh.geometry.getAttribute("position");
  const vertices = new Float32Array(positions.count * 3);
  const point = new THREE.Vector3();
  for (let index = 0; index < positions.count; index += 1) {
    point.fromBufferAttribute(positions, index).applyMatrix4(part.mesh.matrix);
    point.toArray(vertices, index * 3);
  }
  const source = part.mesh.geometry.index;
  const indices = new Uint32Array(source?.count ?? positions.count);
  if (source) for (let index = 0; index < source.count; index += 1) indices[index] = source.getX(index);
  else for (let index = 0; index < positions.count; index += 1) indices[index] = index;
  return { vertices, indices };
}

export function Watercraft({
  rig,
  surface,
  clock,
  showAnchors,
  showProxy,
  showExploded,
  finishMode = "marine",
  mode = "drive",
  bodyRef: externalBody,
}: {
  rig: VesselRig;
  surface: WaterSurface;
  clock: PhysicsClock;
  showAnchors: boolean;
  showProxy: boolean;
  showExploded: boolean;
  finishMode?: VesselFinishMode;
  mode?: ControlMode;
  bodyRef?: MutableRefObject<RapierRigidBody | null>;
}) {
  const vehicle = useRef<EcctrlVehicleHandle>(null);
  const waterMaskRef = useRef<THREE.Mesh>(null);
  const nozzleSubmergedByName = useRef<Record<string, number>>({});
  const joystickLRef = useRef({ x: 0, y: 0 });
  const joystickRRef = useRef({ x: 0, y: 0 });
  const movementRef = useRef<VehicleInput>({
    throttle: 0,
    steerLeft: false,
    steerRight: false,
    boost: false,
    brake: false,
    joystickL: joystickLRef.current,
    joystickR: joystickRRef.current,
  });
  const wakeMeshRef = useRef<THREE.Mesh>(null);
  const wakeMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const wakeDampRef = useRef({ strength: 0 });
  const explodeDampRef = useRef({ factor: showExploded ? 1 : 0 });
  const actuationDampRef = useRef({ steer: 0, spinVel: 0, spinAngle: 0, radarAngle: 0 });
  const lastSteerCmdRef = useRef(0);
  const lastThrottleCmdRef = useRef(0);
  const lastBoostCmdRef = useRef(false);
  const lastForwardThrustRef = useRef(0);

  const localBody = useRef<RapierRigidBody | null>(null);
  const bodyRef = externalBody ?? localBody;
  const scratch = useMemo(
    () => ({
      pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } as MutableVesselPose,
      quaternion: new THREE.Quaternion(),
      forward: new THREE.Vector3(),
      replaySample: {
        time: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        velocity: [0, 0, 0],
        submergedPercent: 0,
        draftMetres: 0,
        impactG: 0,
      } as ReplaySample,
    }),
    [],
  );
  const prevVyRef = useRef(0);
  const recordingRef = useRef(false);
  const replayModeRef = useRef<"live" | "play" | "scrub">("live");
  const [replaying, setReplaying] = useState(false);
  const replayTimeRef = useRef(0);

  const initial = useMemo(() => initialVesselPosition(rig), [rig]);
  const solver = useMemo(() => buildRigSolver(rig), [rig]);
  const reverseThrusterNames = useMemo(
    () => new Set(rig.thrusters.filter((thruster) => thruster.reverse).map((thruster) => `${rig.spec.id}-${thruster.id}`)),
    [rig],
  );
  const colliders = useMemo(() => rig.parts.filter((part) => part.collider).map((part) => ({ part, data: colliderData(part) })), [rig]);
  const actuatedParts = useMemo(
    () =>
      rig.parts
        .filter((part) => Boolean(part.actuation))
        .map((part) => ({
          part,
          baseRot: [part.mesh.rotation.x, part.mesh.rotation.y, part.mesh.rotation.z] as const,
        })),
    [rig],
  );
  const collisionCells = useMemo(
    () =>
      rig.collisionCells.map((cell) => ({
        id: cell.id,
        vertices: new Float32Array(cell.vertices.flat()),
      })),
    [rig],
  );
  const displacement = useMemo(
    () =>
      rig.displacementCells.map((cell) => {
        const geometry = convexGeometry(cell.vertices);
        const wire = new THREE.EdgesGeometry(geometry);
        geometry.dispose();
        return {
          cell,
          vertices: new Float32Array(cell.vertices.flat()),
          wire,
        };
      }),
    [rig],
  );
  const massProperties = useMemo(
    () => ({
      mass: rig.mass.massKg,
      centerOfMass: { x: rig.mass.centerOfMass[0], y: rig.mass.centerOfMass[1], z: rig.mass.centerOfMass[2] },
      principalAngularInertia: {
        x: rig.mass.principalAngularInertia[0],
        y: rig.mass.principalAngularInertia[1],
        z: rig.mass.principalAngularInertia[2],
      },
      angularInertiaLocalFrame: { x: 0, y: 0, z: 0, w: 1 },
    }),
    [rig],
  );
  const waterConfig = useMemo(
    () => ({
      minSubmersion: 0.02,
      fullSubmersion: 0.25,
      airThrustScale: 0,
      steeringSubmersion: 0.02,
      maxYawRate:
        rig.spec.family === "personal"
          ? 1.8
          : rig.spec.dimensions.length >= 14
            ? 0.72
            : 1.1,
      // Coordinate smoothly with physical hydro-rudders on powered vessels instead of fighting their yaw torque
      YAW_VEL_P: rig.rudders.length > 0 && rig.thrusters.length > 0 ? 0.7 : 3.2,
      reverseThrustScale: 0.3,
      lateralDragFactor: 3.2,
      brakeDragFactor: 0.7,
    }),
    [rig.rudders.length, rig.spec.dimensions.length, rig.spec.family, rig.thrusters.length],
  );
  const vacantSockets = useMemo(() => {
    const occupied = new Set(rig.parts.map((part) => part.socketId).filter((id): id is string => Boolean(id)));
    return rig.sockets.filter((socket) => !occupied.has(socket.id) && (socket.id.startsWith("Socket_") || socket.kind === "motor"));
  }, [rig.parts, rig.sockets]);

  useEffect(() => () => displacement.forEach((cell) => cell.wire.dispose()), [displacement]);
  useEffect(() => () => {
    bodyRef.current = null;
  }, [bodyRef]);

  useEffect(() => {
    applyVesselFinishMode(rig, finishMode);
  }, [rig, finishMode]);

  useEffect(() => {
    applyAssemblyExplodeFactor(rig, explodeDampRef.current.factor);
    return () => applyAssemblyExplodeFactor(rig, 0);
  }, [rig]);

  useEffect(() => {
    physicsReplay.clear();
    recordingRef.current = false;
    replayModeRef.current = "live";
    setReplaying(false);
    replayTimeRef.current = 0;
    prevVyRef.current = 0;
    resetTelemetry(rig.spec.id, rig.mass.massKg);
    pushTelemetryToDom(true);

    const setReplayActive = (active: boolean) => {
      setReplaying(active);
      const body = vehicle.current?.body;
      if (body) {
        body.setGravityScale(active ? 0 : 1, false);
        if (active) {
          body.setLinvel({ x: 0, y: 0, z: 0 }, false);
          body.setAngvel({ x: 0, y: 0, z: 0 }, false);
          body.resetForces(false);
          body.resetTorques(false);
        }
      }
      if (active) vehicle.current?.resetMovement();
    };

    const placeBody = (position: readonly [number, number, number]) => {
      const body = vehicle.current?.body;
      if (!body) return;
      body.setGravityScale(1, false);
      body.setTranslation({ x: position[0], y: position[1], z: position[2] }, true);
      body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      body.resetForces(true);
      body.resetTorques(true);
      prevVyRef.current = 0;
    };
    const reset = () => {
      replayModeRef.current = "live";
      setReplayActive(false);
      recordingRef.current = false;
      physicsReplay.clear();
      placeBody(initial);
      resetTelemetry(rig.spec.id, rig.mass.massKg);
      pushTelemetryToDom(true);
    };
    const drop = (heightM: number) => {
      replayModeRef.current = "live";
      setReplayActive(false);
      physicsReplay.clear();
      recordingRef.current = true;
      placeBody([0, heightM, 0]);
      resetTelemetry(rig.spec.id, rig.mass.massKg);
      telemetry.recording = true;
      telemetry.altitudeM = heightM;
      telemetry.maxAltitudeM = heightM;
      pushTelemetryToDom(true);
    };
    const replay = (event: { action: string; timeSec?: number }) => {
      if (event.action === "record-start") {
        replayModeRef.current = "live";
        setReplayActive(false);
        physicsReplay.clear();
        recordingRef.current = true;
        telemetry.recording = true;
        telemetry.replaying = false;
      } else if (event.action === "record-stop") {
        recordingRef.current = false;
        telemetry.recording = false;
      } else if (event.action === "play") {
        if (physicsReplay.frameCount === 0) return;
        recordingRef.current = false;
        replayModeRef.current = "play";
        setReplayActive(true);
        if (replayTimeRef.current >= physicsReplay.durationSec - 1e-3) replayTimeRef.current = 0;
        telemetry.recording = false;
        telemetry.replaying = true;
      } else if (event.action === "scrub") {
        if (physicsReplay.frameCount === 0) return;
        recordingRef.current = false;
        replayModeRef.current = "scrub";
        setReplayActive(true);
        replayTimeRef.current = Math.max(0, Math.min(physicsReplay.durationSec, event.timeSec ?? 0));
        telemetry.recording = false;
        telemetry.replaying = true;
      } else if (event.action === "live") {
        replayModeRef.current = "live";
        setReplayActive(false);
        telemetry.replaying = false;
        prevVyRef.current = vehicle.current?.body?.linvel().y ?? 0;
      } else if (event.action === "clear") {
        replayModeRef.current = "live";
        setReplayActive(false);
        recordingRef.current = false;
        physicsReplay.clear();
        telemetry.recording = false;
        telemetry.replaying = false;
        telemetry.replayDurationSec = 0;
        telemetry.replayTimeSec = 0;
        telemetry.replayFrames = 0;
      }
      pushTelemetryToDom(true);
    };
    const offReset = onMarinaCommand("reset", reset);
    const offDrop = onMarinaDrop(drop);
    const offReplay = onReplayControl(replay);
    return () => {
      offReset();
      offDrop();
      offReplay();
    };
  }, [initial, rig]);

  useBeforePhysicsStep((world) => {
    const controller = vehicle.current;
    if (!controller) return;
    const body = controller.body;
    if (!body) return;
    bodyRef.current = body;
    const dt = world.timestep > 0 ? world.timestep : WATER_DT;
    if (replayModeRef.current !== "live") {
      if (replayModeRef.current === "play") {
        replayTimeRef.current += dt;
        if (replayTimeRef.current >= physicsReplay.durationSec) {
          replayTimeRef.current = physicsReplay.durationSec;
          replayModeRef.current = "scrub";
        }
      }
      const sample = scratch.replaySample;
      if (physicsReplay.sampleAt(replayTimeRef.current, sample)) {
        body.setTranslation({ x: sample.position[0], y: sample.position[1], z: sample.position[2] }, true);
        body.setRotation({ x: sample.rotation[0], y: sample.rotation[1], z: sample.rotation[2], w: sample.rotation[3] }, true);
        body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        body.resetForces(true);
        body.resetTorques(true);
        telemetry.altitudeM = sample.position[1];
        telemetry.verticalSpeedMps = sample.velocity[1];
        telemetry.speedKmh = Math.hypot(sample.velocity[0], sample.velocity[1], sample.velocity[2]) * 3.6;
        telemetry.submergedPercent = sample.submergedPercent;
        telemetry.draftMetres = sample.draftMetres;
        telemetry.impactG = sample.impactG;
        telemetry.replayTimeSec = sample.time;
        telemetry.replayDurationSec = physicsReplay.durationSec;
        telemetry.replayFrames = physicsReplay.frameCount;
        telemetry.replaying = true;
      }
      return;
    }

    const stats = solver.step(body, surface, WATER_GRAVITY, clock.time, dt);
    const pose = readBodyPose(body, scratch.pose);
    const nozzleSubmerged = sampleNozzleSubmersions(
      rig,
      pose,
      surface,
      clock.time,
      stats.submergedFraction,
      nozzleSubmergedByName.current,
    );
    telemetry.nozzlePercent = nozzleSubmerged * 100;
    controller.setWaterState({
      submergedFraction: stats.submergedFraction,
      nozzleSubmerged,
      nozzleSubmergedByName: nozzleSubmergedByName.current,
    });

    const enabled = mode !== "deck";
    const touchJoy = useJoystickStore.getState().joysticks.default;
    const touchBtns = useButtonStore.getState().buttons;
    const joyActive = Boolean(enabled && touchJoy?.active);
    const joyX = joyActive && touchJoy ? touchJoy.x : 0;
    const joyY = joyActive && touchJoy ? touchJoy.y : 0;

    const throttleCmd = enabled
      ? Math.abs(driveInput.throttle) > 0.01
        ? driveInput.throttle
        : Math.abs(joyY) > 0.08
          ? THREE.MathUtils.clamp(joyY, -1, 1)
          : 0
      : 0;
    const steerCmd = enabled
      ? Math.abs(driveInput.steer) > 0.01
        ? driveInput.steer
        : Math.abs(joyX) > 0.08
          ? -THREE.MathUtils.clamp(joyX, -1, 1)
          : 0
      : 0;
    const boostCmd = Boolean(enabled && (driveInput.boost || touchBtns.boost));
    const brakeCmd = Boolean(enabled && (driveInput.brake || touchBtns.brake));

    lastThrottleCmdRef.current = throttleCmd;
    lastSteerCmdRef.current = steerCmd;
    lastBoostCmdRef.current = boostCmd;

    if (!enabled) {
      controller.resetMovement();
    } else {
      const movement = movementRef.current;
      const kbSteer = driveInput.steer;
      joystickLRef.current.x = Math.abs(kbSteer) > 0.01 ? 0 : joyX;
      joystickLRef.current.y = Math.abs(driveInput.throttle) > 0.01 ? 0 : joyY;
      joystickRRef.current.x = 0;
      joystickRRef.current.y = 0;
      movement.throttle = throttleCmd;
      movement.steerLeft = kbSteer > 0.12;
      movement.steerRight = kbSteer < -0.12;
      movement.boost = boostCmd;
      movement.brake = brakeCmd;
      movement.joystickL = joystickLRef.current;
      movement.joystickR = joystickRRef.current;
      controller.setMovement(movement);
    }

    const rudderStats = stepHydrodynamicRudders(
      rig,
      body,
      pose,
      surface,
      clock.time,
      steerCmd,
      lastForwardThrustRef.current,
      dt,
    );
    telemetry.rudderAngleDeg = rudderStats.angleDeg;
    telemetry.rudderForceNewton = rudderStats.totalForceNewton;

    const velocity = body.linvel();
    const rawImpactG = (velocity.y - prevVyRef.current) / (dt * 9.81);
    prevVyRef.current = velocity.y;
    const impactG = Number.isFinite(rawImpactG) ? rawImpactG : 0;
    const totalSpeedKmh = Math.hypot(velocity.x, velocity.y, velocity.z) * 3.6;
    const draftNow = transformedDraft(rig.displacementCells, pose, surface, clock.time);
    telemetry.altitudeM = pose.position[1];
    telemetry.verticalSpeedMps = velocity.y;
    telemetry.impactG = impactG;
    if (Math.abs(impactG) > telemetry.peakImpactG) telemetry.peakImpactG = Math.abs(impactG);
    if (totalSpeedKmh > telemetry.peakSpeedKmh) telemetry.peakSpeedKmh = totalSpeedKmh;
    if (draftNow > telemetry.maxPlungeM) telemetry.maxPlungeM = draftNow;
    if (pose.position[1] > telemetry.maxAltitudeM) telemetry.maxAltitudeM = pose.position[1];
    if (recordingRef.current) {
      physicsReplay.capture(
        clock.time,
        pose,
        velocity.x,
        velocity.y,
        velocity.z,
        stats.submergedFraction * 100,
        draftNow,
        impactG,
      );
      telemetry.replayDurationSec = physicsReplay.durationSec;
      telemetry.replayTimeSec = physicsReplay.durationSec;
      telemetry.replayFrames = physicsReplay.frameCount;
    }
  });

  useAfterPhysicsStep(() => {
    if (replayModeRef.current !== "live") return;
    const body = vehicle.current?.body;
    if (body) solver.release(body);
  });

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);

    // Smooth click-clack exploded-view CAD part separation via maath/easing damp
    const targetExplode = showExploded ? 1 : 0;
    if (Math.abs(explodeDampRef.current.factor - targetExplode) > 1e-4) {
      damp(explodeDampRef.current, "factor", targetExplode, 0.14, dt);
      if (Math.abs(explodeDampRef.current.factor - targetExplode) <= 1e-4) {
        explodeDampRef.current.factor = targetExplode;
      }
      applyAssemblyExplodeFactor(rig, explodeDampRef.current.factor);
    }
    if (waterMaskRef.current) {
      waterMaskRef.current.visible = !showExploded && explodeDampRef.current.factor < 0.02;
    }

    // Live ref actuation of steering wheels, handlebars, tillers, outboards, nozzles, rudders, propellers, and radar arrays
    const act = actuationDampRef.current;
    damp(act, "steer", lastSteerCmdRef.current, 0.1, dt);
    const targetSpin = lastThrottleCmdRef.current * (lastBoostCmdRef.current ? 46 : 28);
    damp(act, "spinVel", targetSpin, 0.14, dt);
    act.spinAngle = (act.spinAngle + act.spinVel * dt) % (Math.PI * 2);
    act.radarAngle = (act.radarAngle + 1.45 * dt) % (Math.PI * 2);

    for (let i = 0; i < actuatedParts.length; i += 1) {
      const { part, baseRot } = actuatedParts[i]!;
      const spec = part.actuation!;
      const axis = spec.axis ?? "y";
      const gain = spec.gain ?? 1;
      let deltaAngle = 0;
      if (spec.kind === "steer-yaw" || spec.kind === "steer-roll" || spec.kind === "helm-wheel") deltaAngle = act.steer * gain;
      else if (spec.kind === "prop-spin") deltaAngle = act.spinAngle * gain;
      else if (spec.kind === "radar-spin") deltaAngle = act.radarAngle * gain;

      const extraYaw = spec.steerYawGain ? act.steer * spec.steerYawGain : 0;
      part.mesh.rotation.set(
        baseRot[0] + (axis === "x" ? deltaAngle : 0),
        baseRot[1] + (axis === "y" ? deltaAngle : 0) + extraYaw,
        baseRot[2] + (axis === "z" ? deltaAngle : 0),
      );
    }

    const controller = vehicle.current;
    if (!controller) return;
    const body = controller.body;
    if (!body) return;
    bodyRef.current = body;

    if (replayModeRef.current !== "live") {
      pushTelemetryToDom();
      return;
    }

    const pose = readBodyPose(body, scratch.pose);
    const velocity = body.linvel();
    const stats = solver.stats;
    const { quaternion, forward } = scratch;
    quaternion.set(pose.rotation[0], pose.rotation[1], pose.rotation[2], pose.rotation[3]);
    forward.set(0, 0, 1).applyQuaternion(quaternion);
    let thrust = 0;
    let forwardThrust = 0;
    let reverseThrust = 0;
    controller.propellersInfo.forEach((info) => {
      const value = info.current;
      const signed = value.worldThrustDir.dot(forward) * (value.maxThrust ?? 0) * value.finalThrottle;
      thrust += signed;
      if (value.name && reverseThrusterNames.has(value.name)) reverseThrust += signed;
      else forwardThrust += signed;
    });
    lastForwardThrustRef.current = forwardThrust;
    telemetry.displacedLitres = stats.submergedVolume * 1000;
    telemetry.submergedPercent = stats.submergedFraction * 100;
    telemetry.waterplaneM2 = stats.waterplaneArea;
    telemetry.draftMetres = transformedDraft(rig.displacementCells, pose, surface, clock.time);
    telemetry.speedKmh = Math.hypot(velocity.x, velocity.y, velocity.z) * 3.6;
    telemetry.thrustNewton = thrust;
    telemetry.forwardThrustNewton = forwardThrust;
    telemetry.reverseThrustNewton = reverseThrust;
    telemetry.throttleCommand = controller.input.throttle ?? 0;
    telemetry.boostCommand = Boolean(controller.input.boost);
    telemetry.boostActive = mode !== "deck" && lastBoostCmdRef.current && lastThrottleCmdRef.current > 0 && Math.abs(thrust) > 0;
    telemetry.mode = mode;
    telemetry.finite =
      Number.isFinite(pose.position[0]) &&
      Number.isFinite(pose.position[1]) &&
      Number.isFinite(pose.position[2]) &&
      Number.isFinite(velocity.x) &&
      Number.isFinite(velocity.y) &&
      Number.isFinite(velocity.z) &&
      Number.isFinite(stats.submergedVolume);
    telemetry.ready = telemetry.finite && (stats.submergedCells > 0 || pose.position[1] > 1);

    pushTelemetryToDom();

    const targetWake = stats.submergedFraction > 0.01 ? THREE.MathUtils.clamp(telemetry.speedKmh / 24, 0, 1) : 0;
    damp(wakeDampRef.current, "strength", targetWake, 0.16, dt);
    const wakeMesh = wakeMeshRef.current;
    const wakeMat = wakeMatRef.current;
    if (wakeMesh && wakeMat) {
      const w = wakeDampRef.current.strength;
      wakeMesh.visible = w > 0.02;
      wakeMesh.scale.set(0.75 + w * 0.9, 1, 0.7 + w * 1.4);
      wakeMat.opacity = w * 0.36;
    }
  });

  return (
    <EcctrlVehicle
      ref={vehicle}
      enable={!replaying}
      colliders={false}
      ccd
      position={initial}
      linearDamping={0.03}
      angularDamping={0.12}
      canSleep={false}
      name={`${rig.spec.id}-physics`}
      waterConfig={waterConfig}
    >
      <CuboidCollider args={[0.1, 0.1, 0.1]} sensor massProperties={massProperties} />
      {colliders.map(({ part, data }) =>
        part.trimesh ? (
          <TrimeshCollider key={part.id} args={[data.vertices, data.indices]} mass={0} friction={0.75} />
        ) : (
          <ConvexHullCollider key={part.id} args={[data.vertices]} mass={0} friction={0.45} restitution={0} />
        ),
      )}
      {collisionCells.map(({ id, vertices }) => (
        <ConvexHullCollider key={id} args={[vertices]} mass={0} friction={0.8} />
      ))}
      <Bvh firstHitOnly>
        <primitive object={rig.root} />
      </Bvh>
      {rig.waterMaskGeometry && (
        <mesh
          ref={waterMaskRef}
          geometry={rig.waterMaskGeometry}
          renderOrder={2}
          visible={!showExploded}
          raycast={() => {}}
        >
          <meshBasicMaterial colorWrite={false} depthWrite depthTest side={THREE.FrontSide} />
        </mesh>
      )}
      <mesh
        ref={wakeMeshRef}
        position={[0, 0.02, -rig.spec.dimensions.length * 0.52]}
        rotation={[-Math.PI / 2, 0, 0]}
        renderOrder={4}
        visible={false}
        raycast={() => {}}
      >
        <ringGeometry args={[rig.spec.dimensions.width * 0.28, rig.spec.dimensions.width * 0.54, 16]} />
        <meshBasicMaterial ref={wakeMatRef} color="#bae6fd" transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      {vacantSockets.map((socket) => (
        <mesh key={`ghost-${socket.id}`} position={socket.position} raycast={() => {}}>
          <boxGeometry args={[0.36, 0.24, 0.36]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.2} depthWrite={false} />
        </mesh>
      ))}
      {rig.thrusters.map((thruster) => (
        <ThrustPropeller
          key={thruster.id}
          name={`${rig.spec.id}-${thruster.id}`}
          position={thruster.position}
          rotation={thruster.rotation}
          maxThrust={thruster.maxThrust}
          boostMultiplier={thruster.reverse ? 1 : (thruster.boostMultiplier ?? 1.8)}
          torqueRatio={0}
          debug={false}
          showPropellerModel={false}
        />
      ))}
      {showProxy &&
        displacement.map(({ cell, wire }) => (
          <lineSegments key={`debug-${cell.id}`} geometry={wire}>
            <lineBasicMaterial color="#ff4fd8" transparent opacity={0.7} depthWrite={false} />
          </lineSegments>
        ))}
      {showAnchors &&
        Object.entries(rig.anchors).map(([id, anchor]) => (
          <mesh key={id} position={anchor}>
            <octahedronGeometry args={[0.09, 0]} />
            <meshBasicMaterial color={id === "helm" ? "#ff4fd8" : "#64f5ff"} depthTest={false} />
          </mesh>
        ))}
    </EcctrlVehicle>
  );
}
