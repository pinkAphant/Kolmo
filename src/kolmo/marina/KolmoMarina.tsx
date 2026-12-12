import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CuboidCollider, RigidBody } from "@react-three/rapier";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  cloneKhrBundle,
  disposeKhrBundle,
  type EcctrlPropellerTag,
  type KhrAssetBundle,
} from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import type { EcctrlVehicleHandle, WaterConfigType } from "@pinkaphant/ecctrl/vehicle";
import { detectSoftwareGl } from "../../core/glCapabilities";
import { createMarinaSpeedboatBundle } from "../../core/kolmoSilos";
import {
  WaveField,
  createWaveSpectrum,
  createWaveSurface,
  type WaterSurface,
} from "../../water";
import { useBuoyancy, usePhysicsClock, type PhysicsClock } from "../../water-react";
import { KolmoPlayer, type KolmoPlayerTelemetry } from "../KolmoPlayer";
import { KolmoVehicle } from "../KolmoVehicle";

const IS_SOFTWARE_GL = detectSoftwareGl();

export type MarinaSeaStateId = "calm" | "chop" | "swell";

interface SeaStateSpec {
  readonly id: MarinaSeaStateId;
  readonly label: string;
  readonly wavelength: number;
  readonly amplitude: number;
  readonly steepness: number;
  readonly seed: number;
}

const SEA_STATES: readonly SeaStateSpec[] = [
  { id: "calm", label: "Calm Harbor", wavelength: 20, amplitude: 0.14, steepness: 0.35, seed: 11 },
  { id: "chop", label: "Harbor Chop", wavelength: 16, amplitude: 0.34, steepness: 0.58, seed: 29 },
  { id: "swell", label: "Open Swell", wavelength: 28, amplitude: 0.62, steepness: 0.72, seed: 73 },
];

const BOAT_WATER_CONFIG: Partial<WaterConfigType> = {
  minSubmersion: 0.04,
  fullSubmersion: 0.42,
  airThrustScale: 0.05,
  reverseThrustScale: 0.42,
  steeringSubmersion: 0.08,
  maxYawRate: 1.55,
  YAW_VEL_P: 3.4,
  lateralDragFactor: 3.2,
  brakeDragFactor: 1.1,
};

const MAX_SHADER_WAVES = 8;

function MarinaLighting(): null {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.background = new THREE.Color("#9ecae8");
    scene.fog = null;
    pmrem.dispose();
    return () => {
      envTex.dispose();
    };
  }, [gl, scene]);
  return null;
}

/**
 * Gerstner ocean surface whose vertex shader consumes `WaveField.toUniforms()`
 * directly so rendered crests match `@khr3/world/water` physics 1:1.
 */
function GerstnerOceanMesh({
  waveField,
  clock,
}: {
  readonly waveField: WaveField;
  readonly clock: PhysicsClock;
}): React.JSX.Element {
  const meshRef = useRef<THREE.Mesh>(null);

  const material = useMemo(() => {
    const u = waveField.toUniforms();
    const dirKW = new Array<THREE.Vector4>(MAX_SHADER_WAVES);
    const ampSP = new Array<THREE.Vector4>(MAX_SHADER_WAVES);
    for (let i = 0; i < MAX_SHADER_WAVES; i++) {
      if (i < u.count) {
        dirKW[i] = new THREE.Vector4(
          u.dirKW[i * 4]!,
          u.dirKW[i * 4 + 1]!,
          u.dirKW[i * 4 + 2]!,
          u.dirKW[i * 4 + 3]!,
        );
        ampSP[i] = new THREE.Vector4(
          u.ampSteepPhase[i * 4]!,
          u.ampSteepPhase[i * 4 + 1]!,
          u.ampSteepPhase[i * 4 + 2]!,
          u.ampSteepPhase[i * 4 + 3]!,
        );
      } else {
        dirKW[i] = new THREE.Vector4(1, 0, 0, 0);
        ampSP[i] = new THREE.Vector4(0, 0, 0, 0);
      }
    }

    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uLevel: { value: u.level },
        uWaveCount: { value: Math.min(u.count, MAX_SHADER_WAVES) },
        uDirKW: { value: dirKW },
        uAmpSP: { value: ampSP },
        uSunDir: { value: new THREE.Vector3(0.45, 0.72, -0.52).normalize() },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uLevel;
        uniform int uWaveCount;
        uniform vec4 uDirKW[${MAX_SHADER_WAVES}];
        uniform vec4 uAmpSP[${MAX_SHADER_WAVES}];
        varying vec3 vWorldPos;
        varying float vCrest;

        void main() {
          vec4 wp0 = modelMatrix * vec4(position, 1.0);
          float x0 = wp0.x;
          float z0 = wp0.z;

          float dxSum = 0.0;
          float dzSum = 0.0;
          float ySum = uLevel;

          for (int i = 0; i < ${MAX_SHADER_WAVES}; i++) {
            if (i >= uWaveCount) break;
            vec4 d = uDirKW[i];
            vec4 a = uAmpSP[i];
            float theta = d.z * (d.x * x0 + d.y * z0) - d.w * uTime + a.z;
            float s = sin(theta);
            float c = cos(theta);
            dxSum += a.w * d.x * c;
            dzSum += a.w * d.y * c;
            ySum += a.x * s;
          }

          vec3 worldDisplaced = vec3(x0 + dxSum, ySum, z0 + dzSum);
          vWorldPos = worldDisplaced;
          vCrest = clamp((ySum - uLevel) * 1.6, 0.0, 1.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(worldDisplaced, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        varying vec3 vWorldPos;
        varying float vCrest;

        vec3 kolmoFlatFaceNormal(vec3 wp) {
          vec3 dx = dFdx(wp);
          vec3 dy = dFdy(wp);
          vec3 fn = cross(dx, dy);
          float len2 = dot(fn, fn);
          if (len2 < 1e-12) return vec3(0.0, 1.0, 0.0);
          fn *= inversesqrt(len2);
          return fn.y < 0.0 ? -fn : fn;
        }

        void main() {
          // Crisp Dreamcast / PS2 geometric triangle facet normals (zero smooth interpolation)
          vec3 N = kolmoFlatFaceNormal(vWorldPos);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);
          vec3 H = normalize(L + V);

          float ndotl = max(dot(N, L), 0.0);
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);
          float spec = step(0.985, max(dot(N, H), 0.0)) * 0.85 + pow(max(dot(N, H), 0.0), 64.0) * 0.65;

          vec3 deepCol = vec3(0.03, 0.16, 0.28);
          vec3 shallowCol = vec3(0.06, 0.38, 0.50);
          vec3 skyCol = vec3(0.60, 0.79, 0.94);

          vec3 base = mix(deepCol, shallowCol, 0.22 + 0.58 * ndotl + 0.2 * vCrest);
          vec3 col = mix(base, skyCol, clamp(fresnel * 0.68, 0.0, 0.74));
          col += vec3(1.0, 0.97, 0.90) * spec;
          col = mix(col, vec3(0.90, 0.96, 1.0), smoothstep(0.58, 0.94, vCrest) * 0.30);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }, [waveField]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  useFrame(({ camera }) => {
    material.uniforms.uTime!.value = clock.time;
    const mesh = meshRef.current;
    if (mesh) {
      // Snap plane center in 4 m increments under camera so wave resolution stays crisp
      const sx = Math.round(camera.position.x / 4) * 4;
      const sz = Math.round(camera.position.z / 4) * 4;
      mesh.position.set(sx, 0, sz);
    }
  });

  return (
    <mesh
      ref={meshRef}
      rotation={[-Math.PI / 2, 0, 0]}
      receiveShadow
      material={material}
    >
      <planeGeometry args={[520, 520, 180, 180]} />
    </mesh>
  );
}

function MarinaPierAndChannel(): React.JSX.Element {
  return (
    <group name="kolmo_marina_pier">
      {/* Main timber launch dock at x = -4.2 m, deck top at y = 0.85 m */}
      <RigidBody type="fixed" colliders={false} position={[-4.2, 0.65, 0]} friction={0.95}>
        <CuboidCollider args={[2.2, 0.2, 9.5]} />
        <mesh castShadow receiveShadow>
          <boxGeometry args={[4.4, 0.4, 19.0]} />
          <meshStandardMaterial color="#8c6846" roughness={0.86} metalness={0.04} />
        </mesh>
      </RigidBody>

      {/* Pier pilings */}
      {[-8.5, -4.2, 0, 4.2, 8.5].map((z) => (
        <React.Fragment key={z}>
          <mesh position={[-2.2, -0.6, z]} castShadow receiveShadow>
            <cylinderGeometry args={[0.16, 0.18, 3.4, 10]} />
            <meshStandardMaterial color="#4a3829" roughness={0.92} />
          </mesh>
          <mesh position={[-6.2, -0.6, z]} castShadow receiveShadow>
            <cylinderGeometry args={[0.16, 0.18, 3.4, 10]} />
            <meshStandardMaterial color="#4a3829" roughness={0.92} />
          </mesh>
        </React.Fragment>
      ))}

      {/* Approach boardwalk */}
      <RigidBody type="fixed" colliders={false} position={[-11.4, 0.65, 0]} friction={0.95}>
        <CuboidCollider args={[5.0, 0.2, 2.2]} />
        <mesh castShadow receiveShadow>
          <boxGeometry args={[10.0, 0.4, 4.4]} />
          <meshStandardMaterial color="#7d5c3e" roughness={0.88} metalness={0.04} />
        </mesh>
      </RigidBody>

      {/* Deep seabed floor below water so anything sinking stops cleanly */}
      <RigidBody type="fixed" colliders={false} position={[0, -18, 0]}>
        <CuboidCollider args={[260, 0.5, 260]} />
      </RigidBody>

      {/* Channel marker buoys (port red, starboard green) along +Z course */}
      {[28, 62, 98, 138, 180].map((z, i) => (
        <React.Fragment key={z}>
          <mesh position={[-9.5 - i * 1.4, 0.55, z]} castShadow>
            <cylinderGeometry args={[0.32, 0.48, 1.5, 12]} />
            <meshStandardMaterial color="#dc2626" roughness={0.45} metalness={0.12} />
          </mesh>
          <mesh position={[12.5 + i * 1.4, 0.55, z]} castShadow>
            <cylinderGeometry args={[0.32, 0.48, 1.5, 12]} />
            <meshStandardMaterial color="#16a34a" roughness={0.45} metalness={0.12} />
          </mesh>
        </React.Fragment>
      ))}
    </group>
  );
}

/**
 * Clones Nat's existing `createMarinaSpeedboatBundle()` and attaches the outboard
 * `<ThrustPropeller>` spec at the submerged torpedo gearcase (`[0, -0.24, -2.46]`)
 * so `<KolmoVehicle>` + `useBuoyancy` drives it natively via `@pinkaphant/ecctrl`.
 */
function buildMotorizedMarinaBoatBundle(): KhrAssetBundle {
  const cloned = cloneKhrBundle(createMarinaSpeedboatBundle());
  const propMount = new THREE.Group();
  propMount.name = "outboard_prop_0";
  propMount.position.set(0, -0.24, -2.46);
  // Rotate +Y thrust axis to +Z forward bow propulsion
  propMount.quaternion.setFromEuler(new THREE.Euler(Math.PI * 0.5, 0, 0));
  cloned.scene.add(propMount);
  cloned.scene.updateMatrixWorld(true);

  const outboardProp: EcctrlPropellerTag = {
    nodeName: "outboard_prop_0",
    object: propMount,
    position: [0, -0.24, -2.46],
    quaternion: [
      propMount.quaternion.x,
      propMount.quaternion.y,
      propMount.quaternion.z,
      propMount.quaternion.w,
    ],
    maxThrust: 9600,
    boostMultiplier: 1.55,
    maxGimbalAngle: 0.42,
    torqueRatio: 0,
    spinVisual: false,
  };

  return {
    ...cloned,
    propellers: [outboardProp],
  };
}

function BuoyantMarinaBoat({
  boatSerial,
  surface,
  clock,
  vehicleRef,
}: {
  readonly boatSerial: number;
  readonly surface: WaterSurface;
  readonly clock: PhysicsClock;
  readonly vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
}): React.JSX.Element {
  const boatBundle = useMemo(() => buildMotorizedMarinaBoatBundle(), [boatSerial]);

  useEffect(() => {
    return () => {
      disposeKhrBundle(boatBundle, { disposeTemplate: false });
    };
  }, [boatBundle]);

  // Real @khr3/world/water polyhedral hydrostatics + EcctrlVehicle.setWaterState sync
  useBuoyancy(() => vehicleRef.current?.body ?? null, {
    surface,
    clock,
    fluidDensity: 1025,
    drag: { linear: 1.4, quadratic: 0.65, angular: 1.85 },
    slamming: 0.35,
    addedMass: 0.3,
    vehicle: vehicleRef,
  });

  return (
    <KolmoVehicle
      key={`marina-boat-${boatSerial}`}
      ref={vehicleRef}
      bundle={boatBundle}
      position={[0.6, 0.32, 0]}
      waterConfig={BOAT_WATER_CONFIG}
    />
  );
}

function MarinaSceneContents({
  seaState,
  boatSerial,
  avatarScene,
  onTelemetry,
}: {
  readonly seaState: SeaStateSpec;
  readonly boatSerial: number;
  readonly avatarScene?: THREE.Object3D | null;
  readonly onTelemetry: (t: Readonly<KolmoPlayerTelemetry>) => void;
}): React.JSX.Element {
  const vehicleRef = useRef<EcctrlVehicleHandle | null>(null);
  const clock = usePhysicsClock(0);

  const { waveField, surface } = useMemo(() => {
    const waves = createWaveSpectrum({
      seed: seaState.seed,
      count: 6,
      wavelength: seaState.wavelength,
      amplitude: seaState.amplitude,
      heading: 0.38,
      spread: 0.65,
      steepness: seaState.steepness,
    });
    const field = new WaveField({ waves, level: 0, gravity: 9.81, maxTotalSteepness: 0.78 });
    return {
      waveField: field,
      surface: createWaveSurface(field),
    };
  }, [seaState]);

  return (
    <>
      <GerstnerOceanMesh waveField={waveField} clock={clock} />
      <MarinaPierAndChannel />
      <BuoyantMarinaBoat
        boatSerial={boatSerial}
        surface={surface}
        clock={clock}
        vehicleRef={vehicleRef}
      />
      <KolmoPlayer
        spawnPosition={[-3.4, 1.78, -0.5]}
        vehicleRef={vehicleRef}
        avatarScene={avatarScene}
        onTelemetry={onTelemetry}
      />
    </>
  );
}

export interface KolmoMarinaProps {
  readonly avatarScene?: THREE.Object3D | null;
  readonly onOpenSandbox?: () => void;
  readonly onOpenEvolution?: () => void;
  readonly onOpenWorldEditor?: () => void;
}

export function KolmoMarina({
  avatarScene,
  onOpenSandbox,
  onOpenEvolution,
  onOpenWorldEditor,
}: KolmoMarinaProps): React.JSX.Element {
  const [seaStateId, setSeaStateId] = useState<MarinaSeaStateId>("chop");
  const [boatSerial, setBoatSerial] = useState(0);

  const hudSpeedRef = useRef<HTMLSpanElement>(null);
  const hudModeRef = useRef<HTMLSpanElement>(null);

  const seaState = useMemo(
    () => SEA_STATES.find((s) => s.id === seaStateId) ?? SEA_STATES[1]!,
    [seaStateId],
  );

  const handleTelemetry = useCallback((tel: Readonly<KolmoPlayerTelemetry>) => {
    if (hudSpeedRef.current) {
      const knots = tel.speedKmh * 0.539957;
      hudSpeedRef.current.textContent =
        tel.mode === "vehicle" ? `${knots.toFixed(1)} kt` : `${Math.round(tel.speedKmh)} km/h`;
    }
    if (hudModeRef.current) {
      hudModeRef.current.textContent =
        tel.mode === "vehicle"
          ? "Helm · W/S Throttle · A/D Steer · Shift Boost · E Disembark"
          : tel.canBoard
            ? "On dock · Press E to board KHR-V28"
            : "On dock · Walk to boat & press E";
    }
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-950 text-slate-100">
      <Canvas
        shadows={!IS_SOFTWARE_GL}
        dpr={IS_SOFTWARE_GL ? 1 : [1, 2]}
        gl={{
          antialias: !IS_SOFTWARE_GL,
          powerPreference: "high-performance",
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
        }}
        camera={{ fov: 50, near: 0.1, far: 900, position: [-7.5, 4.2, -7.2] }}
      >
        <MarinaLighting />
        <hemisphereLight args={["#d8ecff", "#254962", 0.95]} />
        <directionalLight
          position={[36, 52, -28]}
          intensity={1.85}
          color="#fff4dd"
          castShadow={!IS_SOFTWARE_GL}
          shadow-mapSize={[2048, 2048]}
          shadow-camera-left={-45}
          shadow-camera-right={45}
          shadow-camera-top={45}
          shadow-camera-bottom={-45}
          shadow-camera-near={5}
          shadow-camera-far={180}
          shadow-bias={-0.0004}
        />

        <PhysicsWorld gravity={[0, -9.81, 0]}>
          <MarinaSceneContents
            seaState={seaState}
            boatSerial={boatSerial}
            avatarScene={avatarScene}
            onTelemetry={handleTelemetry}
          />
        </PhysicsWorld>
      </Canvas>

      {/* Top-Left Readout */}
      <div className="pointer-events-none fixed left-4 top-4 z-20 flex flex-col gap-1">
        <div className="flex items-baseline gap-2.5 text-sm text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
          <span className="font-semibold tracking-tight">Kolmo Marina</span>
          <span aria-hidden="true" className="text-white/40">·</span>
          <span className="text-white/85">KHR-V28 Offshore Runabout</span>
        </div>
        <div className="flex items-baseline gap-2.5 font-mono text-xs tabular-nums text-white/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
          <span ref={hudSpeedRef} className="text-base font-semibold text-white">
            0 km/h
          </span>
          <span ref={hudModeRef} className="text-white/80">
            On dock · Walk to boat &amp; press E
          </span>
        </div>
      </div>

      {/* Bottom Dock */}
      <div className="fixed bottom-4 left-1/2 z-20 flex max-w-[96vw] -translate-x-1/2 flex-wrap items-center justify-center gap-2.5 rounded-lg border border-white/12 bg-slate-950/92 px-3 py-2 text-xs shadow-lg">
        <div className="flex items-center gap-0.5 rounded-md bg-white/5 p-0.5">
          {SEA_STATES.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSeaStateId(s.id)}
              className={`cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium transition-colors ${
                seaStateId === s.id ? "bg-white text-slate-950" : "text-slate-300 hover:text-white"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setBoatSerial((n) => n + 1)}
          className="cursor-pointer whitespace-nowrap rounded px-2 py-1 font-medium text-slate-200 hover:bg-white/10 hover:text-white"
        >
          Reset boat
        </button>

        <span aria-hidden="true" className="h-4 w-px bg-white/15" />

        <div className="flex items-center gap-0.5 rounded-md bg-white/5 p-0.5" role="navigation" aria-label="CLARITY modes">
          {onOpenSandbox && (
            <button
              type="button"
              onClick={onOpenSandbox}
              className="cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white"
            >
              Proving Ground
            </button>
          )}
          <button
            type="button"
            aria-current="page"
            className="cursor-default whitespace-nowrap rounded bg-white px-2 py-1 text-xs font-medium text-slate-950"
          >
            Marina
          </button>
          {onOpenEvolution && (
            <button
              type="button"
              onClick={onOpenEvolution}
              className="cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white"
            >
              Evolution Arena
            </button>
          )}
          {onOpenWorldEditor && (
            <button
              type="button"
              onClick={onOpenWorldEditor}
              className="cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white"
            >
              World
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
