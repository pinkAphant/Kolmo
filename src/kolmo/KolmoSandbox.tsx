import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useThree } from "@react-three/fiber";
import { CuboidCollider, RigidBody } from "@react-three/rapier";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  cloneKhrBundle,
  DEFAULT_CRUMPLE_ZONES,
  disposeKhrBundle,
  getZoneCrushStep,
  type KhrAssetBundle,
  type VehicleDamageWords,
} from "@khr3/core";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { buildProceduralVehicle } from "./garage/vehicleBuilder";
import { disposeRigBundle, rigToKhrBundle } from "./garage/rigBundle";
import {
  DEFAULT_LOADOUT,
  type FinishPresetId,
  type VehicleArchetypeId,
  type WheelPresetId,
} from "./garage/vehicleSpecs";
import { WEAPON_ARCHETYPES } from "./launchers/armory/engine/weaponSpecs";
import type { WeaponArchetypeId } from "./launchers/armory/types/physicsSchema";
import { KhrCollider, PhysicsWorld } from "@khr3/core/react";
import { detectSoftwareGl } from "../core/glCapabilities";
import {
  KolmoPlayer,
  type KolmoPilotMode,
  type KolmoPlayerTelemetry,
} from "./KolmoPlayer";
import {
  KolmoVehicle,
  computeVehicleSpawnY,
  type KolmoPanelDetachedEvent,
} from "./KolmoVehicle";
import {
  hasKolmoRemoteAssets,
  loadKolmoGlbManifest,
  logMissingKolmoAssetsOnce,
  resolveKolmoGlbUrl,
} from "./assetUrl";
import { loadKolmoGlb } from "./sceneLoader";

const IS_SOFTWARE_GL = detectSoftwareGl();

const GARAGE_ARCHETYPES: readonly { readonly id: VehicleArchetypeId; readonly label: string }[] = [
  { id: "car-2door-trunk", label: "2-Door" },
  { id: "car-4door-trunk", label: "4-Door" },
  { id: "pickup", label: "Pickup" },
  { id: "pickup-ext", label: "Ext Cab" },
  { id: "suv-4door", label: "SUV" },
  { id: "minivan", label: "Minivan" },
];

const GARAGE_WHEELS: readonly { readonly id: WheelPresetId; readonly label: string }[] = [
  { id: "five-spoke", label: "5-Spoke" },
  { id: "rally", label: "Rally" },
  { id: "steelie", label: "Steelie" },
  { id: "turbofan", label: "Turbofan" },
  { id: "beadlock", label: "Beadlock" },
];

const GARAGE_FINISHES: readonly { readonly id: FinishPresetId; readonly label: string }[] = [
  { id: "factory-gloss", label: "Gloss" },
  { id: "cad-harlequin", label: "Harlequin" },
  { id: "kolmo-flat", label: "Flat" },
  { id: "matte-primer", label: "Primer" },
];

const LAUNCHER_OPTIONS: readonly { readonly id: WeaponArchetypeId; readonly label: string }[] = (
  Object.keys(WEAPON_ARCHETYPES) as WeaponArchetypeId[]
).map((id) => ({
  id,
  label: WEAPON_ARCHETYPES[id].shortName,
}));

interface LoadedSceneProp {
  readonly id: string;
  readonly name: string;
  readonly bundle: KhrAssetBundle;
  readonly position: [number, number, number];
}

interface StaticGlbPlacement {
  readonly key: string;
  readonly url: string;
  readonly position: [number, number, number];
  readonly rotationY?: number;
  readonly colliderHalfExtents?: [number, number, number];
  readonly colliderCenterY?: number;
}

const GARAGE_AND_TRACK_PROPS: readonly StaticGlbPlacement[] = [
  // Open Garage Service Bay (west flank beside spawn, x = -7..-11m)
  {
    key: "garage-lift",
    url: "/assets/glb/garage_car_lift_2post.glb",
    position: [-8.2, 0, -1.5],
    rotationY: Math.PI * 0.5,
    colliderHalfExtents: [1.65, 1.8, 0.52],
    colliderCenterY: 1.8,
  },
  {
    key: "garage-chest",
    url: "/assets/glb/garage_tool_chest_rolling.glb",
    position: [-10.8, 0, 2.2],
    rotationY: Math.PI * 0.5,
    colliderHalfExtents: [0.43, 0.67, 0.26],
    colliderCenterY: 0.67,
  },
  {
    key: "garage-tires",
    url: "/assets/glb/garage_tire_rack_floor.glb",
    position: [-10.8, 0, -4.4],
    rotationY: Math.PI * 0.5,
    colliderHalfExtents: [0.9, 0.86, 0.29],
    colliderCenterY: 0.86,
  },
  {
    key: "garage-hoist",
    url: "/assets/glb/garage_engine_hoist.glb",
    position: [-8.6, 0, 3.6],
    rotationY: -0.5,
    colliderHalfExtents: [0.52, 0.82, 0.82],
    colliderCenterY: 0.82,
  },
  {
    key: "garage-compressor",
    url: "/assets/glb/garage_air_compressor_60gal.glb",
    position: [-10.8, 0, 0.4],
    rotationY: Math.PI * 0.5,
    colliderHalfExtents: [0.32, 0.84, 0.32],
    colliderCenterY: 0.84,
  },

  // Glancing Curb Bollard Gate (z = 14.5m, clips door_fl cleanly)
  {
    key: "bollard-gate-l",
    url: "/assets/glb/c12_cobble_curb_bollard_3x1.glb",
    position: [2.2, 0, 14.5],
    rotationY: Math.PI * 0.5,
    colliderHalfExtents: [1.5, 0.48, 0.25],
    colliderCenterY: 0.48,
  },

  // Angled Concrete Jersey Barrier Chicane — Left Wing (z = 21m)
  {
    key: "jersey-chicane-l1",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [2.2, 0, 20.5],
    rotationY: 1.22,
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "jersey-chicane-l2",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [3.2, 0, 23.3],
    rotationY: 1.22,
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },

  // Angled Concrete Jersey Barrier Chicane — Right Wing (z = 27m)
  {
    key: "jersey-chicane-r1",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [-2.5, 0, 26.5],
    rotationY: -1.22,
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "jersey-chicane-r2",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [-3.5, 0, 29.3],
    rotationY: -1.22,
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },

  // Main Head-On Concrete Jersey Crash Wall (z = 37m, double-stacked for hood/bumper/door impacts)
  {
    key: "wall-j1",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [-4.5, 0, 37],
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "wall-j2",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [-1.5, 0, 37],
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "wall-j3",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [1.5, 0, 37],
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "wall-j4",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [4.5, 0, 37],
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "wall-j2-top",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [-1.5, 0.82, 37],
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "wall-j3-top",
    url: "/assets/glb/barrier_jersey_concrete_3m.glb",
    position: [1.5, 0.82, 37],
    colliderHalfExtents: [1.5, 0.42, 0.31],
    colliderCenterY: 0.42,
  },
  {
    key: "wall-water-l",
    url: "/assets/glb/barrier_jersey_plastic_water.glb",
    position: [6.8, 0, 36.2],
    rotationY: -0.25,
    colliderHalfExtents: [0.9, 0.41, 0.28],
    colliderCenterY: 0.41,
  },
  {
    key: "wall-water-r",
    url: "/assets/glb/barrier_jersey_plastic_water.glb",
    position: [-6.8, 0, 36.2],
    rotationY: 0.25,
    colliderHalfExtents: [0.9, 0.41, 0.28],
    colliderCenterY: 0.41,
  },

  // Runway Streetlights
  {
    key: "lamp-l1",
    url: "/assets/glb/L_LightPole_12gon.glb",
    position: [9.5, 0, 6],
    rotationY: -Math.PI * 0.5,
    colliderHalfExtents: [0.22, 2.7, 0.22],
    colliderCenterY: 2.7,
  },
  {
    key: "lamp-l2",
    url: "/assets/glb/L_LightPole_12gon.glb",
    position: [9.5, 0, 24],
    rotationY: -Math.PI * 0.5,
    colliderHalfExtents: [0.22, 2.7, 0.22],
    colliderCenterY: 2.7,
  },
  {
    key: "lamp-r1",
    url: "/assets/glb/L_LightPole_12gon.glb",
    position: [-9.5, 0, 12],
    rotationY: Math.PI * 0.5,
    colliderHalfExtents: [0.22, 2.7, 0.22],
    colliderCenterY: 2.7,
  },
  {
    key: "lamp-r2",
    url: "/assets/glb/L_LightPole_12gon.glb",
    position: [-9.5, 0, 30],
    rotationY: Math.PI * 0.5,
    colliderHalfExtents: [0.22, 2.7, 0.22],
    colliderCenterY: 2.7,
  },
];

function SandboxLighting(): null {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.background = new THREE.Color("#b4d4ee");
    scene.fog = null;
    pmrem.dispose();
    return () => {
      envTex.dispose();
    };
  }, [gl, scene]);
  return null;
}

function StaticGlbPropField(): React.JSX.Element | null {
  const remoteEnabled = hasKolmoRemoteAssets();
  const [templates, setTemplates] = useState<ReadonlyMap<string, KhrAssetBundle>>(
    () => new Map(),
  );

  useEffect(() => {
    if (!remoteEnabled) {
      logMissingKolmoAssetsOnce("ProvingGround");
      return;
    }
    let cancelled = false;
    const loaded = new Map<string, KhrAssetBundle>();

    (async () => {
      const manifest = await loadKolmoGlbManifest();
      if (cancelled || manifest.size === 0) return;

      const uniqueUrls = Array.from(new Set(GARAGE_AND_TRACK_PROPS.map((p) => p.url))).filter(
        (url) => {
          const filename = url.split("/").pop() ?? "";
          return manifest.has(filename);
        },
      );

      await Promise.all(
        uniqueUrls.map(async (url) => {
          try {
            const bundle = await loadKolmoGlb(resolveKolmoGlbUrl(url));
            bundle.scene.traverse((obj) => {
              if (obj instanceof THREE.Mesh) {
                obj.castShadow = true;
                obj.receiveShadow = true;
              }
            });
            loaded.set(url, bundle);
          } catch {
            // Skip missing remote GLB cleanly without inventing placeholder geometry.
          }
        }),
      );

      if (!cancelled) {
        setTemplates(new Map(loaded));
      } else {
        for (const b of loaded.values()) disposeKhrBundle(b, { disposeTemplate: true });
      }
    })().catch(() => {
      // Remote manifest/assets unavailable; fail cleanly with zero placeholder geometry.
    });

    return () => {
      cancelled = true;
      for (const b of loaded.values()) {
        disposeKhrBundle(b, { disposeTemplate: true });
      }
    };
  }, [remoteEnabled]);

  const instances = useMemo(() => {
    if (templates.size === 0) return [];
    return GARAGE_AND_TRACK_PROPS.flatMap((spec) => {
      const tpl = templates.get(spec.url);
      if (!tpl) return [];
      const cloned = cloneKhrBundle(tpl);
      return [{ spec, bundle: cloned }];
    });
  }, [templates]);

  useEffect(() => {
    return () => {
      for (const item of instances) {
        disposeKhrBundle(item.bundle, { disposeTemplate: false });
      }
    };
  }, [instances]);

  if (instances.length === 0) {
    return null;
  }

  return (
    <group name="kolmo_garage_props">
      {instances.map(({ spec, bundle }) => (
        <RigidBody
          key={spec.key}
          type="fixed"
          colliders={false}
          position={spec.position}
          rotation={[0, spec.rotationY ?? 0, 0]}
          restitution={0.12}
          friction={0.65}
        >
          {spec.colliderHalfExtents && (
            <CuboidCollider
              args={spec.colliderHalfExtents}
              position={[0, spec.colliderCenterY ?? spec.colliderHalfExtents[1], 0]}
            />
          )}
          <primitive object={bundle.scene} dispose={null} />
        </RigidBody>
      ))}
    </group>
  );
}

function ProvingGroundSurface(): React.JSX.Element {
  const { gl } = useThree();

  const { asphaltTex, concreteTex } = useMemo(() => {
    const maxAniso = gl.capabilities.getMaxAnisotropy();

    const aSize = 256;
    const aCanvas = document.createElement("canvas");
    aCanvas.width = aSize;
    aCanvas.height = aSize;
    const aCtx = aCanvas.getContext("2d");
    if (aCtx) {
      aCtx.fillStyle = "#3b4048";
      aCtx.fillRect(0, 0, aSize, aSize);
      for (let y = 0; y < aSize; y += 2) {
        for (let x = 0; x < aSize; x += 2) {
          const h = ((x * 73856093) ^ (y * 19349663)) & 31;
          const v = 50 + (h - 15);
          aCtx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
          aCtx.fillRect(x, y, 2, 2);
        }
      }
      aCtx.strokeStyle = "rgba(20,24,30,0.22)";
      aCtx.lineWidth = 2;
      aCtx.strokeRect(1, 1, aSize - 2, aSize - 2);
    }
    const aTex = new THREE.CanvasTexture(aCanvas);
    aTex.wrapS = THREE.RepeatWrapping;
    aTex.wrapT = THREE.RepeatWrapping;
    aTex.repeat.set(36, 36);
    aTex.anisotropy = maxAniso;
    aTex.colorSpace = THREE.SRGBColorSpace;

    const cSize = 128;
    const cCanvas = document.createElement("canvas");
    cCanvas.width = cSize;
    cCanvas.height = cSize;
    const cCtx = cCanvas.getContext("2d");
    if (cCtx) {
      cCtx.fillStyle = "#8f969e";
      cCtx.fillRect(0, 0, cSize, cSize);
      for (let y = 0; y < cSize; y += 2) {
        for (let x = 0; x < cSize; x += 2) {
          const h = ((x * 83492791) ^ (y * 297121507)) & 15;
          const v = 138 + (h - 7);
          cCtx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
          cCtx.fillRect(x, y, 2, 2);
        }
      }
      cCtx.strokeStyle = "rgba(55,62,70,0.35)";
      cCtx.lineWidth = 2;
      cCtx.strokeRect(1, 1, cSize - 2, cSize - 2);
    }
    const cTex = new THREE.CanvasTexture(cCanvas);
    cTex.wrapS = THREE.RepeatWrapping;
    cTex.wrapT = THREE.RepeatWrapping;
    cTex.repeat.set(4, 5);
    cTex.anisotropy = maxAniso;
    cTex.colorSpace = THREE.SRGBColorSpace;

    return { asphaltTex: aTex, concreteTex: cTex };
  }, [gl]);

  useEffect(() => {
    return () => {
      asphaltTex.dispose();
      concreteTex.dispose();
    };
  }, [asphaltTex, concreteTex]);

  return (
    <group name="kolmo_proving_ground">
      <RigidBody type="fixed" colliders={false} position={[0, -0.5, 0]} friction={1.15}>
        <CuboidCollider args={[110, 0.5, 110]} />
        <mesh position={[0, 0.5, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[220, 220]} />
          <meshStandardMaterial map={asphaltTex} roughness={0.92} metalness={0.04} />
        </mesh>
      </RigidBody>

      <mesh position={[-9.0, 0.012, -0.5]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[7.2, 13.5]} />
        <meshStandardMaterial
          map={concreteTex}
          roughness={0.88}
          metalness={0.04}
          polygonOffset
          polygonOffsetFactor={-1}
        />
      </mesh>

      <mesh position={[-5.2, 0.015, 18]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[0.16, 46]} />
        <meshStandardMaterial color="#e5e7eb" roughness={0.85} polygonOffset polygonOffsetFactor={-2} />
      </mesh>
      <mesh position={[5.2, 0.015, 18]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[0.16, 46]} />
        <meshStandardMaterial color="#e5e7eb" roughness={0.85} polygonOffset polygonOffsetFactor={-2} />
      </mesh>
      {[2, 8, 14, 20, 26, 32].map((z) => (
        <mesh key={z} position={[0, 0.015, z]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[0.14, 2.8]} />
          <meshStandardMaterial color="#fbbf24" roughness={0.85} polygonOffset polygonOffsetFactor={-2} />
        </mesh>
      ))}
    </group>
  );
}

function LoadedGlbProp({ item }: { readonly item: LoadedSceneProp }): React.JSX.Element {
  const dynBodies = item.bundle.bodies.filter((b) => !b.isKinematic);
  if (dynBodies.length === 0) {
    return (
      <RigidBody type="fixed" colliders="trimesh" position={item.position}>
        <primitive object={item.bundle.scene} dispose={null} />
      </RigidBody>
    );
  }
  const primary = dynBodies[0]!;
  return (
    <RigidBody type="dynamic" colliders={false} position={item.position}>
      <primitive object={item.bundle.scene} dispose={null} />
      {primary.colliders.map((c, idx) => (
        <KhrCollider
          key={`${item.id}-col-${idx}`}
          c={c}
          mass={primary.colliders.length > 0 ? primary.mass / primary.colliders.length : primary.mass}
        />
      ))}
    </RigidBody>
  );
}

export interface KolmoSandboxProps {
  readonly avatarScene?: THREE.Object3D | null;
  readonly onAvatarLoaded?: (scene: THREE.Object3D, label: string) => void;
  readonly onOpenMarina?: () => void;
  readonly onOpenEvolution?: () => void;
  readonly onOpenWorldEditor?: () => void;
}

/**
 * Playable Kolmo Proving Ground powered by `threejs-khr-garage`:
 * Walk with `<Ecctrl>`, press `E` to board any of the 6 procedural KHR Garage archetypes
 * (or any dropped `.glb`), drive into the concrete wall, and watch doors, hood,
 * fenders, mirrors, bumpers, and trunk detach cleanly on impact.
 */
export function KolmoSandbox({
  avatarScene,
  onAvatarLoaded,
  onOpenMarina,
  onOpenEvolution,
  onOpenWorldEditor,
}: KolmoSandboxProps): React.JSX.Element {
  const vehicleRef = useRef<EcctrlVehicleHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const hudSpeedRef = useRef<HTMLSpanElement | null>(null);
  const hudDriveInfoRef = useRef<HTMLSpanElement | null>(null);
  const hudDamageRef = useRef<HTMLSpanElement | null>(null);
  const hudHintRef = useRef<HTMLSpanElement | null>(null);

  const [archetype, setArchetype] = useState<VehicleArchetypeId>("car-2door-trunk");
  const [wheelPreset, setWheelPreset] = useState<WheelPresetId>("five-spoke");
  const [finish, setFinish] = useState<FinishPresetId>("factory-gloss");
  const [equippedLauncher, setEquippedLauncher] = useState<WeaponArchetypeId | null>(null);
  const [vehicleSerial, setVehicleSerial] = useState(0);
  const [customVehicleBundle, setCustomVehicleBundle] = useState<{
    readonly label: string;
    readonly bundle: KhrAssetBundle;
  } | null>(null);
  const [loadedProps, setLoadedProps] = useState<readonly LoadedSceneProp[]>([]);
  const [detachedEvents, setDetachedEvents] = useState<readonly KolmoPanelDetachedEvent[]>([]);
  const [dockOpen, setDockOpen] = useState(true);
  const [dragActive, setDragActive] = useState(false);

  // Build real procedural KHR Garage vehicle bundle synchronously on frame 0
  const garageBundle = useMemo(() => {
    const rig = buildProceduralVehicle({
      ...DEFAULT_LOADOUT,
      archetype,
      finish,
      bodyColorHex: finish === "factory-gloss" ? "#c62828" : undefined,
      wheelPuck: {
        ...DEFAULT_LOADOUT.wheelPuck,
        preset: wheelPreset,
      },
    });
    const bundle = rigToKhrBundle(rig, true);
    bundle.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    return bundle;
  }, [archetype, wheelPreset, finish]);

  // StrictMode-safe disposal of replaced garage vehicle bundles
  const garageBundleRef = useRef<KhrAssetBundle | null>(null);
  useEffect(() => {
    garageBundleRef.current = garageBundle;
    return () => {
      if (garageBundleRef.current === garageBundle) garageBundleRef.current = null;
      queueMicrotask(() => {
        if (garageBundleRef.current !== garageBundle) {
          disposeRigBundle(garageBundle);
        }
      });
    };
  }, [garageBundle]);

  // StrictMode-safe disposal of replaced custom uploaded .glb bundles
  const customVehicleRef = useRef<KhrAssetBundle | null>(null);
  useEffect(() => {
    const cur = customVehicleBundle?.bundle ?? null;
    customVehicleRef.current = cur;
    return () => {
      if (!cur) return;
      if (customVehicleRef.current === cur) customVehicleRef.current = null;
      queueMicrotask(() => {
        if (customVehicleRef.current !== cur) {
          disposeKhrBundle(cur, { disposeTemplate: true });
        }
      });
    };
  }, [customVehicleBundle]);

  const activeCarBundle = customVehicleBundle?.bundle ?? garageBundle;
  const activeSpawnY = useMemo(
    () => computeVehicleSpawnY(activeCarBundle, 0, 0.03),
    [activeCarBundle],
  );

  const activeVehicleLabel = useMemo(() => {
    if (customVehicleBundle) return customVehicleBundle.label;
    const archLabel = GARAGE_ARCHETYPES.find((a) => a.id === archetype)?.label ?? archetype;
    return `KHR Garage · ${archLabel}`;
  }, [customVehicleBundle, archetype]);

  const totalBreakawayPanels = useMemo(
    () =>
      activeCarBundle.bodies.filter(
        (b) => !b.isKinematic && (b.joint !== null || b.breakaway !== undefined),
      ).length,
    [activeCarBundle],
  );

  const handleResetVehicle = useCallback(() => {
    setDetachedEvents([]);
    if (hudDamageRef.current) hudDamageRef.current.textContent = "0/12 crumple zones";
    setVehicleSerial((n) => n + 1);
  }, []);

  const handleSelectArchetype = useCallback((next: VehicleArchetypeId) => {
    setCustomVehicleBundle(null);
    setArchetype(next);
    setDetachedEvents([]);
    setVehicleSerial((n) => n + 1);
  }, []);

  const handleSelectWheel = useCallback((next: WheelPresetId) => {
    setCustomVehicleBundle(null);
    setWheelPreset(next);
    setDetachedEvents([]);
    setVehicleSerial((n) => n + 1);
  }, []);

  const handleSelectFinish = useCallback((next: FinishPresetId) => {
    setCustomVehicleBundle(null);
    setFinish(next);
    setDetachedEvents([]);
    setVehicleSerial((n) => n + 1);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "KeyR" && !e.repeat) {
        handleResetVehicle();
      } else if (e.code === "KeyH" && !e.repeat) {
        setDockOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleResetVehicle]);

  const handlePanelDetached = useCallback((ev: KolmoPanelDetachedEvent) => {
    setDetachedEvents((prev) => [...prev, ev]);
  }, []);

  const handleDamageChange = useCallback((damage: VehicleDamageWords) => {
    if (!hudDamageRef.current) return;
    let activeZones = 0;
    let totalSteps = 0;
    for (let z = 0; z < DEFAULT_CRUMPLE_ZONES.length; z += 1) {
      const step = getZoneCrushStep(damage, z);
      if (step > 0) {
        activeZones += 1;
        totalSteps += step;
      }
    }
    hudDamageRef.current.textContent =
      activeZones === 0
        ? "0/12 crumple zones"
        : `${activeZones}/12 crumple zones (${totalSteps} steps)`;
  }, []);

  const handleTelemetry = useCallback((tel: Readonly<KolmoPlayerTelemetry>) => {
    if (hudSpeedRef.current) {
      hudSpeedRef.current.textContent = `${Math.round(tel.speedKmh)} km/h`;
    }
    if (hudDriveInfoRef.current) {
      hudDriveInfoRef.current.textContent =
        tel.mode === "vehicle"
          ? `Gear ${Math.max(1, tel.gearIndex + 1)} · ${Math.round(tel.engineRpm)} rpm · ${tel.groundedWheels}/${tel.totalWheels} wheels`
          : "On foot";
    }
    if (hudHintRef.current) {
      if (tel.mode === "foot" && tel.canBoard) {
        hudHintRef.current.textContent = "Press E to enter vehicle";
      } else if (tel.mode === "vehicle") {
        hudHintRef.current.textContent = "W/S Drive · A/D Steer · Space Brake · E Exit · R Reset";
      } else {
        hudHintRef.current.textContent = equippedLauncher
          ? "WASD Walk · Space Jump · F Fire · Q Reload · T Rack · E Board"
          : "WASD Walk · Space Jump · E Board vehicle";
      }
    }
  }, [equippedLauncher]);

  const handleModeChange = useCallback((_nextMode: KolmoPilotMode) => {
    // Telemetry updates DOM refs directly inside useFrame
  }, []);

  const loadAvatarGlbFile = useCallback(
    async (file: File) => {
      try {
        const bytes = await file.arrayBuffer();
        const loaded = await loadKolmoGlb(bytes);
        loaded.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });
        onAvatarLoaded?.(loaded.scene, file.name);
      } catch (err) {
        console.error("KolmoSandbox: Avatar GLB load failed", err);
      }
    },
    [onAvatarLoaded],
  );

  const loadGlbFile = useCallback(
    async (file: File) => {
      try {
        const bytes = await file.arrayBuffer();
        const loaded = await loadKolmoGlb(bytes);
        let hasSkinnedMesh = false;
        loaded.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
          if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
            hasSkinnedMesh = true;
          }
        });

        if (loaded.wheels.length > 0 || loaded.propellers.length > 0) {
          setCustomVehicleBundle({ label: file.name.replace(/\.glb$/i, ""), bundle: loaded });
          setDetachedEvents([]);
          setVehicleSerial((n) => n + 1);
        } else if (hasSkinnedMesh && onAvatarLoaded) {
          onAvatarLoaded(loaded.scene, file.name);
        } else {
          const idx = loadedProps.length;
          setLoadedProps((prev) => [
            ...prev,
            {
              id: `${file.name}-${Date.now()}`,
              name: file.name,
              bundle: loaded,
              position: [-4.0 - idx * 2.2, 0.8, 6],
            },
          ]);
        }
      } catch (err) {
        console.error("KolmoSandbox: GLB load failed", err);
      }
    },
    [loadedProps.length, onAvatarLoaded],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragActive(false);
      const file = Array.from(e.dataTransfer.files).find((f) => /\.(glb|gltf|vrm)$/i.test(f.name));
      if (file) void loadGlbFile(file);
    },
    [loadGlbFile],
  );

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-slate-950 text-slate-100"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={handleDrop}
    >
      <Canvas
        shadows={!IS_SOFTWARE_GL}
        dpr={IS_SOFTWARE_GL ? 1 : [1, 2]}
        gl={{
          antialias: !IS_SOFTWARE_GL,
          powerPreference: "high-performance",
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
        }}
        camera={{ fov: 48, near: 0.1, far: 500, position: [5.4, 2.8, -5.2] }}
      >
        <SandboxLighting />
        <hemisphereLight args={["#d8ecff", "#5c6470", 0.9]} />
        <directionalLight
          position={[32, 46, -20]}
          intensity={1.75}
          color="#fff3da"
          castShadow={!IS_SOFTWARE_GL}
          shadow-mapSize={[2048, 2048]}
          shadow-camera-left={-45}
          shadow-camera-right={45}
          shadow-camera-top={55}
          shadow-camera-bottom={-35}
          shadow-camera-near={5}
          shadow-camera-far={160}
          shadow-bias={-0.0004}
        />

        <PhysicsWorld gravity={[0, -9.81, 0]}>
          <ProvingGroundSurface />
          <StaticGlbPropField />

          <KolmoVehicle
            key={`kolmo-veh-${archetype}-${wheelPreset}-${finish}-${vehicleSerial}-${customVehicleBundle ? "custom" : "garage"}`}
            ref={vehicleRef}
            bundle={activeCarBundle}
            position={[0, activeSpawnY, 0]}
            breakImpulseScale={1.0}
            defaultBreakImpulseNs={1600}
            onPanelDetached={handlePanelDetached}
            onDamageChange={handleDamageChange}
          />

          {loadedProps.map((item) => (
            <LoadedGlbProp key={item.id} item={item} />
          ))}

          <KolmoPlayer
            spawnPosition={[3.0, 0.92, -0.4]}
            vehicleRef={vehicleRef}
            avatarScene={avatarScene}
            equippedLauncher={equippedLauncher}
            onModeChange={handleModeChange}
            onTelemetry={handleTelemetry}
          />
        </PhysicsWorld>
      </Canvas>

      {/* Quiet Top-Left Readout */}
      <div className="pointer-events-none fixed left-4 top-4 z-20 flex flex-col gap-1">
        <div className="flex items-baseline gap-2.5 text-sm text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
          <span className="font-semibold tracking-tight">Kolmo</span>
          <span aria-hidden="true" className="text-white/40">·</span>
          <span className="text-white/85">{activeVehicleLabel}</span>
        </div>

        <div className="flex items-baseline gap-2.5 font-mono text-xs tabular-nums text-white/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
          <span ref={hudSpeedRef} className="text-base font-semibold text-white">
            0 km/h
          </span>
          <span ref={hudDriveInfoRef} className="text-white/75">
            On foot
          </span>
        </div>

        {totalBreakawayPanels > 0 && (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
            <span ref={hudDamageRef} className="text-sky-200/90">
              0/12 crumple zones
            </span>
            <span aria-hidden="true" className="text-white/35">·</span>
            {detachedEvents.length === 0 ? (
              <span className="text-white/70">
                {totalBreakawayPanels} breakaway panels attached
              </span>
            ) : (
              detachedEvents.map((ev, idx) => (
                <React.Fragment key={`${ev.nodeName}-${idx}`}>
                  {idx > 0 && <span aria-hidden="true" className="text-white/35">·</span>}
                  <span className="font-semibold text-amber-300">
                    {ev.nodeName} detached ({Math.round(ev.impulseNs)} N·s)
                  </span>
                </React.Fragment>
              ))
            )}
          </div>
        )}
      </div>

      {/* Collapsible Bottom Control Dock */}
      <div className="fixed bottom-4 left-1/2 z-20 flex max-w-[96vw] -translate-x-1/2 flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => setDockOpen((v) => !v)}
          className="cursor-pointer rounded bg-slate-950/80 px-2.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-900 hover:text-white"
        >
          {dockOpen ? "Hide controls (H)" : "Show controls (H)"}
        </button>

        {dockOpen && (
          <div className="flex flex-wrap items-center justify-center gap-2.5 rounded-lg border border-white/12 bg-slate-950/92 px-3 py-2 text-xs shadow-lg">
            {/* Archetype switcher */}
            <div className="flex items-center gap-0.5 rounded-md bg-white/5 p-0.5">
              {GARAGE_ARCHETYPES.map((a) => {
                const active = !customVehicleBundle && archetype === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => handleSelectArchetype(a.id)}
                    className={`cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium transition-colors ${
                      active ? "bg-white text-slate-950" : "text-slate-300 hover:text-white"
                    }`}
                  >
                    {a.label}
                  </button>
                );
              })}
            </div>

            <span aria-hidden="true" className="h-4 w-px bg-white/15" />

            {/* Wheel preset selector */}
            <label className="flex items-center gap-1.5 text-slate-400">
              <span className="whitespace-nowrap">Wheels</span>
              <select
                value={wheelPreset}
                onChange={(e) => handleSelectWheel(e.target.value as WheelPresetId)}
                className="cursor-pointer rounded border border-white/15 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                {GARAGE_WHEELS.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.label}
                  </option>
                ))}
              </select>
            </label>

            {/* Finish selector */}
            <label className="flex items-center gap-1.5 text-slate-400">
              <span className="whitespace-nowrap">Finish</span>
              <select
                value={finish}
                onChange={(e) => handleSelectFinish(e.target.value as FinishPresetId)}
                className="cursor-pointer rounded border border-white/15 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                {GARAGE_FINISHES.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>

            {/* khr3-launchers player tool/loadout slot */}
            <label className="flex items-center gap-1.5 text-slate-400">
              <span className="whitespace-nowrap">Tool</span>
              <select
                value={equippedLauncher ?? ""}
                onChange={(e) => {
                  const v = e.target.value;
                  setEquippedLauncher(v ? (v as WeaponArchetypeId) : null);
                }}
                className="cursor-pointer rounded border border-white/15 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                <option value="">Holstered</option>
                {LAUNCHER_OPTIONS.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>

            <span aria-hidden="true" className="h-4 w-px bg-white/15" />

            <input
              ref={fileInputRef}
              type="file"
              accept=".glb,.gltf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void loadGlbFile(f);
                e.target.value = "";
              }}
            />

            <input
              ref={avatarInputRef}
              type="file"
              accept=".glb,.gltf,.vrm"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void loadAvatarGlbFile(f);
                e.target.value = "";
              }}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer whitespace-nowrap rounded px-2 py-1 font-medium text-slate-200 hover:bg-white/10 hover:text-white"
            >
              Load .glb
            </button>

            {onAvatarLoaded && (
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                className="cursor-pointer whitespace-nowrap rounded px-2 py-1 font-medium text-slate-200 hover:bg-white/10 hover:text-white"
              >
                Avatar .glb
              </button>
            )}

            <button
              type="button"
              onClick={handleResetVehicle}
              className="cursor-pointer whitespace-nowrap rounded px-2 py-1 font-medium text-slate-200 hover:bg-white/10 hover:text-white"
            >
              Reset
            </button>

            <span aria-hidden="true" className="h-4 w-px bg-white/15" />

            <div className="flex items-center gap-0.5 rounded-md bg-white/5 p-0.5" role="navigation" aria-label="CLARITY modes">
              <button
                type="button"
                aria-current="page"
                className="cursor-default whitespace-nowrap rounded bg-white px-2 py-1 text-xs font-medium text-slate-950"
              >
                Proving Ground
              </button>

              {onOpenMarina && (
                <button
                  type="button"
                  onClick={onOpenMarina}
                  className="cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white"
                >
                  Marina
                </button>
              )}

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

            <span aria-hidden="true" className="hidden h-4 w-px bg-white/15 xl:inline-block" />

            <span
              ref={hudHintRef}
              className="hidden whitespace-nowrap text-[11px] text-slate-400 xl:inline"
            >
              WASD Walk · Space Jump · E Board vehicle
            </span>
          </div>
        )}
      </div>

      {dragActive && (
        <div className="pointer-events-none fixed inset-0 z-30 flex items-center justify-center border-2 border-sky-400 bg-slate-950/85">
          <div className="rounded-lg border border-sky-400/50 bg-slate-900 px-5 py-3 text-sm text-sky-200">
            Drop a .glb vehicle or scene file to load
          </div>
        </div>
      )}
    </div>
  );
}
