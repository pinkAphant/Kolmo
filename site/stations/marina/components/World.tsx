import { memo, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Grid, OrbitControls } from "@react-three/drei";
import { Container, Text, withOpacity } from "@react-three/uikit";
import { damp3 } from "maath/easing";
import { Physics, type RapierRigidBody } from "@react-three/rapier";
import { createWaveSurface, WaveField } from "@pinkaphant/kolmo/water";
import { usePhysicsClock } from "@pinkaphant/kolmo/water/react";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { anchorWorldPosition, playerLocalFromBodyCenter, resolveBoardingTransition } from "../engine/boarding.js";
import { asternCameraPosition, vesselFrameSpan } from "../engine/camera.js";
import type { Vec3 } from "../engine/cad/types.js";
import {
  spatialPromptDisplaySignal,
  spatialPromptTextSignal,
  spatialPromptVisibleSignal,
} from "../engine/signals.js";
import { onMarinaCommand, telemetry, type ControlMode } from "../engine/telemetry.js";
import { readBodyPose, type MutableVesselPose } from "../engine/vesselPhysics.js";
import type { VesselFinishMode, VesselRig } from "../engine/vessels/types.js";
import { LaunchRamp } from "./LaunchRamp.js";
import { Ocean } from "./Ocean.js";
import { PlayerController } from "./PlayerController.js";
import { Watercraft } from "./Watercraft.js";

const IS_SOFTWARE_GL = (() => {
  if (typeof document === "undefined") return false;
  const probe = document.createElement("canvas");
  const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
  if (!gl) return true;
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
})();

function EnvironmentRig() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const envRT = pmrem.fromScene(room, 0.04);
    const prevEnv = scene.environment;
    scene.environment = envRT.texture;
    room.dispose();
    pmrem.dispose();
    return () => {
      scene.environment = prevEnv;
      envRT.dispose();
    };
  }, [gl, scene]);
  return null;
}

const _promptTarget = new THREE.Vector3();

function SpatialBoardingPrompt({
  rig,
  body,
  player,
  mode,
}: {
  rig: VesselRig;
  body: MutableRefObject<RapierRigidBody | null>;
  player: MutableRefObject<RapierRigidBody | null>;
  mode: ControlMode;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const scratchPose = useMemo<MutableVesselPose>(() => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }), []);

  useFrame(({ camera }, rawDt) => {
    const g = groupRef.current;
    const b = body.current;
    if (!g || !b || !rig.spec.boardable || !rig.anchors.board) {
      if (spatialPromptVisibleSignal.value) spatialPromptVisibleSignal.value = false;
      if (g) g.visible = false;
      return;
    }

    const pose = readBodyPose(b, scratchPose);
    let local: Vec3 = [0, 0, 0];
    if (mode === "deck" && player.current) {
      const p = player.current.translation();
      local = playerLocalFromBodyCenter([p.x, p.y, p.z], pose);
    }

    const transition = resolveBoardingTransition(mode, rig, local);
    if (transition.action === "rejected") {
      if (spatialPromptVisibleSignal.value) spatialPromptVisibleSignal.value = false;
      g.visible = false;
      return;
    }

    const nextText =
      transition.action === "board"
        ? "E - BOARD"
        : transition.action === "helm"
          ? "E - HELM"
          : transition.action === "leave-helm"
            ? "E - DECK"
            : "E - EXIT";
    if (spatialPromptTextSignal.value !== nextText) spatialPromptTextSignal.value = nextText;
    if (!spatialPromptVisibleSignal.value) spatialPromptVisibleSignal.value = true;

    const anchorLocal =
      transition.action === "board"
        ? rig.anchors.board
        : transition.action === "helm"
          ? rig.anchors.helm ?? rig.anchors.board
          : transition.action === "leave-helm"
            ? rig.anchors.helm ?? rig.anchors.board
            : rig.anchors.board;
    const worldAnchor = anchorWorldPosition(anchorLocal, pose);
    _promptTarget.set(worldAnchor[0], worldAnchor[1] + 0.95, worldAnchor[2]);

    g.visible = true;
    if (g.position.lengthSq() < 1e-4) g.position.copy(_promptTarget);
    else damp3(g.position, _promptTarget, 0.09, Math.min(rawDt, 0.05));
    g.quaternion.copy(camera.quaternion);
  });

  return (
    <group ref={groupRef} visible={false}>
      <Container
        display={spatialPromptDisplaySignal}
        pixelSize={0.0044}
        flexDirection="row"
        paddingX={10}
        paddingY={5}
        borderRadius={3}
        borderWidth={1}
        borderColor={withOpacity("#72e3e6", 0.72)}
        backgroundColor={withOpacity("#0c1719", 0.92)}
      >
        <Text fontSize={14} fontWeight="semi-bold" color="#e6f5f2">
          {spatialPromptTextSignal}
        </Text>
      </Container>
    </group>
  );
}

function Simulation({
  rig,
  showAnchors,
  showProxy,
  showExploded,
  showRamp,
  waves,
  finishMode,
  mode,
  onModeChange,
}: {
  rig: VesselRig;
  showAnchors: boolean;
  showProxy: boolean;
  showExploded: boolean;
  showRamp: boolean;
  waves: boolean;
  finishMode: VesselFinishMode;
  mode: ControlMode;
  onModeChange: (mode: ControlMode) => void;
}) {
  const clock = usePhysicsClock();
  const body = useRef<RapierRigidBody | null>(null);
  const player = useRef<RapierRigidBody | null>(null);
  const scratchPose = useMemo<MutableVesselPose>(() => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }), []);
  const [spawn, setSpawn] = useState<{ position: Vec3; key: number }>({ position: [0, 2, 0], key: 0 });
  const field = useMemo(
    () =>
      new WaveField({
        level: 0,
        // Dispersion ω = √(g·k): 0.25x gravity slows wave propagation by exactly 50% in both physics & shader
        gravity: 9.81 * 0.25,
        waves: waves
          ? [
              { amplitude: 0.11, wavelength: 14, heading: 0.25, steepness: 0.5 },
              { amplitude: 0.052, wavelength: 7.2, heading: -0.65, steepness: 0.42, phase: 1.7 },
              { amplitude: 0.024, wavelength: 3.6, heading: 1.1, steepness: 0.34, phase: 3.1 },
              { amplitude: 0.011, wavelength: 1.9, heading: -2.15, steepness: 0.26, phase: 0.9 },
            ]
          : [],
        maxTotalSteepness: 0.68,
      }),
    [waves],
  );
  const surface = useMemo(() => createWaveSurface(field), [field]);

  useEffect(
    () =>
      onMarinaCommand("interact", () => {
        if (!body.current) return;
        const pose = readBodyPose(body.current, scratchPose);
        let local: Vec3 = [0, 0, 0];
        if (mode === "deck" && player.current) {
          const p = player.current.translation();
          local = playerLocalFromBodyCenter([p.x, p.y, p.z], pose);
        }
        const transition = resolveBoardingTransition(mode, rig, local);
        if (transition.action === "rejected") return;
        if (transition.mode === "deck") {
          setSpawn((current) => ({ position: anchorWorldPosition(transition.anchor, pose), key: current.key + 1 }));
        } else player.current = null;
        onModeChange(transition.mode);
      }),
    [mode, onModeChange, rig, scratchPose],
  );

  return (
    <>
      <Ocean field={field} clock={clock} follow={body} />
      {showRamp && <LaunchRamp />}
      <Watercraft
        key={`${rig.spec.id}:${rig.loadoutKey}`}
        rig={rig}
        surface={surface}
        clock={clock}
        showAnchors={showAnchors}
        showProxy={showProxy}
        showExploded={showExploded}
        finishMode={finishMode}
        mode={mode}
        bodyRef={body}
      />
      {mode === "deck" && <PlayerController key={spawn.key} footPosition={spawn.position} bodyRef={player} />}
      <SpatialBoardingPrompt rig={rig} body={body} player={player} mode={mode} />
      <FollowControls rig={rig} body={body} player={player} mode={mode} />
    </>
  );
}

function FollowControls({
  rig,
  body,
  player,
  mode,
}: {
  rig: VesselRig;
  body: MutableRefObject<RapierRigidBody | null>;
  player: MutableRefObject<RapierRigidBody | null>;
  mode: ControlMode;
}) {
  const controls = useRef<OrbitControlsImpl>(null);
  const camera = useThree((state) => state.camera);
  const desired = useMemo(() => new THREE.Vector3(), []);
  const follow = useRef(new THREE.Vector3());
  const followReady = useRef(false);
  const delta = useMemo(() => new THREE.Vector3(), []);
  const scratchPose = useMemo<MutableVesselPose>(() => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }), []);

  useEffect(() => {
    const length = vesselFrameSpan(rig.spec.dimensions);
    followReady.current = false;
    camera.position.set(length * 0.8, Math.max(3.2, length * 0.55), -length * 1.2);
    controls.current?.target.set(0, 0.6, 0);
    controls.current?.update();
  }, [camera, rig]);

  useEffect(
    () =>
      onMarinaCommand("align-camera", () => {
        if (!controls.current || !body.current) return;
        const followed = mode === "deck" && player.current ? player.current : body.current;
        const p = followed.translation();
        const anchor = followed === body.current ? rig.anchors.camera ?? [0, 0.5, 0] : [0, 0.45, 0];
        desired.set(p.x + anchor[0], p.y + anchor[1], p.z + anchor[2]);
        follow.current.copy(desired);
        followReady.current = true;
        const rotation = body.current.rotation();
        const distance = Math.min(24, Math.max(3.2, rig.spec.dimensions.length * 0.9));
        camera.position.set(
          ...asternCameraPosition([desired.x, desired.y, desired.z], [rotation.x, rotation.y, rotation.z, rotation.w], distance),
        );
        controls.current.target.copy(desired);
        controls.current.update();
      }),
    [body, camera, desired, mode, player, rig],
  );

  useFrame((_, rawDt) => {
    if (!controls.current || !body.current) return;
    const followed = mode === "deck" && player.current ? player.current : body.current;
    const p = followed.translation();
    telemetry.playerLocal =
      mode === "deck" && player.current
        ? playerLocalFromBodyCenter([p.x, p.y, p.z], readBodyPose(body.current, scratchPose))
        : null;
    const anchor = followed === body.current ? rig.anchors.camera ?? [0, 0.5, 0] : [0, 0.45, 0];
    desired.set(p.x + anchor[0], p.y + anchor[1], p.z + anchor[2]);
    if (!followReady.current) {
      follow.current.copy(desired);
      followReady.current = true;
    } else {
      damp3(follow.current, desired, 0.12, Math.min(rawDt, 0.05));
    }
    delta.copy(follow.current).sub(controls.current.target);
    camera.position.add(delta);
    controls.current.target.copy(follow.current);
    controls.current.update();
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      target={[0, 0.6, 0]}
      enableDamping={!IS_SOFTWARE_GL}
      dampingFactor={0.08}
      maxPolarAngle={Math.PI * 0.52}
      minDistance={mode === "deck" ? 0.8 : Math.max(1.8, rig.spec.dimensions.width)}
      maxDistance={Math.max(30, rig.spec.dimensions.length * 5)}
    />
  );
}

export const World = memo(function World({
  rig,
  showAnchors,
  showProxy,
  showExploded = false,
  showRamp = true,
  waves,
  finishMode = "marine",
  mode = "drive",
  onModeChange = () => {},
}: {
  rig: VesselRig;
  showAnchors: boolean;
  showProxy: boolean;
  showExploded?: boolean;
  showRamp?: boolean;
  waves: boolean;
  finishMode?: VesselFinishMode;
  mode?: ControlMode;
  onModeChange?: (mode: ControlMode) => void;
}) {
  const length = vesselFrameSpan(rig.spec.dimensions);
  const shadowExtent = Math.max(20, Math.ceil(length * 1.35));
  return (
    <Canvas
      shadows={!IS_SOFTWARE_GL}
      dpr={IS_SOFTWARE_GL ? 1 : [1, 1.75]}
      camera={{ position: [length * 0.65, Math.max(3, length * 0.35), -length * 0.85], fov: 44, near: 0.05, far: 2400 }}
      gl={{
        antialias: !IS_SOFTWARE_GL,
        powerPreference: "high-performance",
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.06,
      }}
    >
      <color attach="background" args={["#d2e0df"]} />
      <fog attach="fog" args={["#d2e0df", 68, 195]} />
      <EnvironmentRig />
      <hemisphereLight args={["#dbeff2", "#1a3c42", 0.95]} />
      <directionalLight
        color="#fff6e3"
        position={[-16, 24, -12]}
        intensity={2.25}
        castShadow={!IS_SOFTWARE_GL}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
        shadow-camera-left={-shadowExtent}
        shadow-camera-right={shadowExtent}
        shadow-camera-top={shadowExtent}
        shadow-camera-bottom={-shadowExtent}
      />
      <directionalLight color="#b4e4ec" position={[16, 9, 14]} intensity={0.65} />
      <Physics timeStep={1 / 60} gravity={[0, -9.81, 0]} numSolverIterations={4}>
        <Simulation
          rig={rig}
          showAnchors={showAnchors}
          showProxy={showProxy}
          showExploded={showExploded}
          showRamp={showRamp}
          waves={waves}
          finishMode={finishMode}
          mode={mode}
          onModeChange={onModeChange}
        />
      </Physics>
      <mesh position={[0, -3.6, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={0} receiveShadow>
        <planeGeometry args={[520, 520]} />
        <meshStandardMaterial color="#76b5b4" roughness={0.95} metalness={0.0} />
      </mesh>
      <Grid
        position={[0, -2.8, 0]}
        args={[80, 80]}
        cellSize={1}
        cellColor="#4c8c90"
        sectionSize={5}
        sectionColor="#2d6e74"
        fadeDistance={95}
        infiniteGrid
      />
    </Canvas>
  );
});
