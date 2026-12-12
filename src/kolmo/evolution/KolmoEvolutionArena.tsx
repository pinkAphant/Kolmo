import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { RigidBody, TrimeshCollider } from "@react-three/rapier";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { KhrAssetBundle } from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { detectSoftwareGl } from "../../core/glCapabilities";
import { formatKolmogorovGene, unpackKolmogorovGene } from "../garage/vehicleBlueprint";
import { buildProceduralVehicle } from "../garage/vehicleBuilder";
import { disposeRigBundle, rigToKhrBundle } from "../garage/rigBundle";
import { KolmoVehicle } from "../KolmoVehicle";

const IS_SOFTWARE_GL = detectSoftwareGl();
import {
  createCarAutopilotState,
  finalizeCarResult,
  stepCarAutopilot,
  type CarAutopilotState,
  type CarKinematicsPose,
} from "./evoAutopilot";
import {
  EVO_STREAM_CHUNK_M,
  buildCourseRangeThreeGroups,
  createCourseData,
  makeSeedForBiome,
  resolveGridSlotSpawnPose,
  type CourseBiomeId,
  type CourseData,
} from "./evoCourse";
import {
  breedNextGeneration,
  createInitialPopulation,
  describeGeneTraits,
  mulberry32,
} from "./evoGenetics";
import { CAR_AMPHIBIOUS_WATER_CONFIG, stepVehicleWaterAndThrusters } from "./waterPhysics";

const PACK_SIZE = 6;
const HEAT_DURATION_S = 28;

const BIOME_OPTIONS: readonly { readonly id: CourseBiomeId; readonly label: string }[] = [
  { id: "rainbow", label: "Rainbow" },
  { id: "city_drawbridge", label: "City Drawbridge" },
  { id: "mountain_valley", label: "Mountain Valley" },
];

interface BuiltPackEntry {
  readonly slot: number;
  readonly gene: number;
  readonly geneHex: string;
  readonly label: string;
  readonly bundle: KhrAssetBundle;
  readonly spawnPos: [number, number, number];
  readonly spawnRot: [number, number, number];
  readonly spawnS: number;
  readonly hasThrusters: boolean;
  readonly hullHalfHeightM: number;
  readonly totalJoints: number;
}

interface EvoHudDomRefs {
  readonly leaderDistRef: React.RefObject<HTMLSpanElement | null>;
  readonly heatTimerRef: React.RefObject<HTMLSpanElement | null>;
  readonly boardRowsRef: React.RefObject<HTMLDivElement | null>;
}

function EvoLighting(): null {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.background = new THREE.Color("#a8cef0");
    scene.fog = null;
    pmrem.dispose();
    return () => {
      envTex.dispose();
    };
  }, [gl, scene]);
  return null;
}

function CourseChunkMesh({
  course,
  chunkIndex,
}: {
  readonly course: CourseData;
  readonly chunkIndex: number;
}): React.JSX.Element {
  const groups = useMemo(() => {
    const sStart = chunkIndex * EVO_STREAM_CHUNK_M;
    const sEnd = sStart + EVO_STREAM_CHUNK_M;
    return buildCourseRangeThreeGroups(course, sStart, sEnd);
  }, [course, chunkIndex]);

  useEffect(() => {
    return () => {
      groups.dispose();
    };
  }, [groups]);

  return (
    <group name={`evo-chunk-${chunkIndex}`}>
      <RigidBody type="fixed" colliders={false} friction={1.1} restitution={0.08}>
        {groups.roadSpans.map((span, i) => (
          <TrimeshCollider key={i} args={[span.positions, span.indices]} />
        ))}
        <primitive object={groups.road} dispose={null} />
      </RigidBody>
      <primitive object={groups.terrain} dispose={null} />
      <primitive object={groups.bollards} dispose={null} />
      <primitive object={groups.decor} dispose={null} />
    </group>
  );
}

const _camTarget = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _camLook = new THREE.Vector3();
const _forwardVec = new THREE.Vector3();
const _upVec = new THREE.Vector3();
const _emptyThrusterParents: ReadonlyMap<string, string | undefined> = new Map();

function EvoPackSimulation({
  course,
  pack,
  generation,
  focusSlot,
  hudRefs,
  onHeatComplete,
}: {
  readonly course: CourseData;
  readonly pack: readonly BuiltPackEntry[];
  readonly generation: number;
  readonly focusSlot: number | null;
  readonly hudRefs: EvoHudDomRefs;
  readonly onHeatComplete: (fitness: Float32Array, bestDistM: number, bestGeneHex: string) => void;
}): React.JSX.Element {
  const vehRefs = useRef<(EcctrlVehicleHandle | null)[]>([]);
  const statesRef = useRef<CarAutopilotState[]>([]);
  const heatElapsedRef = useRef(0);
  const completedRef = useRef(false);
  const uiTimerRef = useRef(0);
  const poseScratchRef = useRef<CarKinematicsPose>({
    x: 0,
    y: 0,
    z: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
  });

  // Reset autopilot state whenever a new generation pack mounts
  useEffect(() => {
    statesRef.current = pack.map((entry) =>
      createCarAutopilotState(entry.slot, entry.gene, entry.totalJoints, entry.spawnS, 0),
    );
    heatElapsedRef.current = 0;
    completedRef.current = false;
    uiTimerRef.current = 0;
  }, [pack]);

  const [chunkWindowStart, setChunkWindowStart] = useState(0);
  const chunkWindowRef = useRef(0);

  useFrame(({ camera }, rawDelta) => {
    const dt = Math.min(rawDelta, 1 / 20);
    if (dt <= 0 || completedRef.current) return;

    heatElapsedRef.current += dt;

    let leaderIdx = 0;
    let leaderMaxS = -Infinity;
    let activeCount = 0;

    for (let i = 0; i < pack.length; i++) {
      const entry = pack[i]!;
      const vh = vehRefs.current[i];
      const st = statesRef.current[i];
      if (!vh || !st) continue;

      const p = vh.currPos;
      const v = vh.currLinVel;
      const q = vh.currQuat;

      const pose = poseScratchRef.current;
      pose.x = p.x;
      pose.y = p.y;
      pose.z = p.z;
      pose.qx = q.x;
      pose.qy = q.y;
      pose.qz = q.z;
      pose.qw = q.w;
      pose.vx = v.x;
      pose.vy = v.y;
      pose.vz = v.z;

      const out = stepCarAutopilot(st, pose, course, entry.hasThrusters, dt);
      vh.setMovement(out.input);

      // Native water ford + rear thruster boost handling from threejs-khr-garage
      const waterY = course.waterLevelAt(st.s, 0);
      stepVehicleWaterAndThrusters(
        vh,
        null,
        _emptyThrusterParents,
        waterY,
        entry.hullHalfHeightM,
        dt,
        out.terminated,
      );

      if (!st.terminated) activeCount++;
      if (st.maxDistM > leaderMaxS) {
        leaderMaxS = st.maxDistM;
        leaderIdx = i;
      }
    }

    // Stream next road chunk ahead of the leader
    const wantedChunk = Math.max(0, Math.floor((Math.max(0, leaderMaxS) - 60) / EVO_STREAM_CHUNK_M));
    if (wantedChunk !== chunkWindowRef.current) {
      chunkWindowRef.current = wantedChunk;
      setChunkWindowStart(wantedChunk);
    }

    // Smooth chase camera on leader (or user-focused slot)
    const camSlot = focusSlot !== null && focusSlot < pack.length ? focusSlot : leaderIdx;
    const camVh = vehRefs.current[camSlot];
    if (camVh) {
      const cp = camVh.currPos;
      _forwardVec.set(0, 0, 1).applyQuaternion(camVh.currQuat);
      const horizLen = Math.hypot(_forwardVec.x, _forwardVec.z);
      const fx = horizLen > 1e-3 ? _forwardVec.x / horizLen : 0;
      const fz = horizLen > 1e-3 ? _forwardVec.z / horizLen : 1;

      _camDesired.set(cp.x - fx * 9.5, cp.y + 4.4, cp.z - fz * 9.5);
      _camTarget.set(cp.x + fx * 6.0, cp.y + 1.1, cp.z + fz * 6.0);
      const alpha = 1 - Math.exp(-6.5 * dt);
      camera.position.lerp(_camDesired, alpha);
      _camLook.lerp(_camTarget, alpha);
      camera.lookAt(_camLook);
    }

    // Throttled DOM-ref HUD update (zero React setState in useFrame)
    uiTimerRef.current += dt;
    if (uiTimerRef.current >= 0.14) {
      uiTimerRef.current = 0;
      if (hudRefs.leaderDistRef.current) {
        hudRefs.leaderDistRef.current.textContent = `${Math.max(0, leaderMaxS).toFixed(1)} m`;
      }
      if (hudRefs.heatTimerRef.current) {
        const rem = Math.max(0, HEAT_DURATION_S - heatElapsedRef.current);
        hudRefs.heatTimerRef.current.textContent = `${rem.toFixed(1)}s`;
      }
      if (hudRefs.boardRowsRef.current) {
        const ranked = pack
          .map((e, idx) => ({
            slot: idx + 1,
            hex: e.geneHex,
            label: e.label,
            dist: Math.max(0, statesRef.current[idx]?.maxDistM ?? 0),
            done: statesRef.current[idx]?.terminated ?? false,
          }))
          .sort((a, b) => b.dist - a.dist);
        hudRefs.boardRowsRef.current.textContent = ranked
          .map((r, rank) => `#${rank + 1} ${r.hex} ${r.label} ${r.dist.toFixed(0)}m${r.done ? " *" : ""}`)
          .join("   |   ");
      }
    }

    // Complete heat when timer expires or every vehicle terminates
    if (heatElapsedRef.current >= HEAT_DURATION_S || (heatElapsedRef.current > 3.5 && activeCount === 0)) {
      completedRef.current = true;
      const fitness = new Float32Array(pack.length);
      let bestDist = 0;
      let bestHex = pack[0]?.geneHex ?? "0x00000000";
      for (let i = 0; i < pack.length; i++) {
        const st = statesRef.current[i];
        if (!st) continue;
        const res = finalizeCarResult(st, st.totalJoints);
        fitness[i] = res.fitness;
        if (res.maxDistM >= bestDist) {
          bestDist = res.maxDistM;
          bestHex = pack[i]!.geneHex;
        }
      }
      onHeatComplete(fitness, bestDist, bestHex);
    }
  });

  const activeChunks = useMemo(
    () => [chunkWindowStart, chunkWindowStart + 1, chunkWindowStart + 2, chunkWindowStart + 3],
    [chunkWindowStart],
  );

  return (
    <>
      {activeChunks.map((idx) => (
        <CourseChunkMesh key={`${course.courseSeed}-${idx}`} course={course} chunkIndex={idx} />
      ))}

      {pack.map((entry, idx) => (
        <KolmoVehicle
          key={`evo-g${generation}-s${entry.slot}-${entry.geneHex}`}
          ref={(inst) => {
            vehRefs.current[idx] = inst;
          }}
          bundle={entry.bundle}
          position={entry.spawnPos}
          rotation={entry.spawnRot}
          waterConfig={CAR_AMPHIBIOUS_WATER_CONFIG}
          breakImpulseScale={1.15}
        />
      ))}
    </>
  );
}

export interface KolmoEvolutionArenaProps {
  readonly onOpenSandbox?: () => void;
  readonly onOpenMarina?: () => void;
  readonly onOpenWorldEditor?: () => void;
}

export function KolmoEvolutionArena({
  onOpenSandbox,
  onOpenMarina,
  onOpenWorldEditor,
}: KolmoEvolutionArenaProps): React.JSX.Element {
  const [biome, setBiome] = useState<CourseBiomeId>("rainbow");
  const [seedNonce, setSeedNonce] = useState(1);
  const [generation, setGeneration] = useState(1);
  const [focusSlot, setFocusSlot] = useState<number | null>(null);
  const [bestRecord, setBestRecord] = useState<{ distM: number; geneHex: string }>({
    distM: 0,
    geneHex: "—",
  });

  const courseSeed = useMemo(
    () => makeSeedForBiome(biome, (0x51a7c300 + seedNonce * 7919) >>> 0),
    [biome, seedNonce],
  );

  const course = useMemo(() => createCourseData(courseSeed), [courseSeed]);

  const [genes, setGenes] = useState<Float64Array>(() =>
    createInitialPopulation(courseSeed, PACK_SIZE),
  );

  // Re-initialize population when course seed/biome changes
  useEffect(() => {
    setGenes(createInitialPopulation(courseSeed, PACK_SIZE));
    setGeneration(1);
    setFocusSlot(null);
    setBestRecord({ distM: 0, geneHex: "—" });
  }, [courseSeed]);

  // Compile all 6 real procedural KHR Garage vehicles for the active generation
  const pack = useMemo<BuiltPackEntry[]>(() => {
    const entries: BuiltPackEntry[] = [];
    for (let i = 0; i < genes.length; i++) {
      const gene = genes[i]! >>> 0;
      const loadout = unpackKolmogorovGene(gene);
      const rig = buildProceduralVehicle(loadout);
      const bundle = rigToKhrBundle(rig, true);
      bundle.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });

      const wheelsForSpawn = bundle.wheels.map((w) => ({
        position: w.position,
        radius: w.radius,
      }));
      const spawn = resolveGridSlotSpawnPose(course, wheelsForSpawn, i, generation - 1, genes.length);
      const traits = describeGeneTraits(gene);

      entries.push({
        slot: i,
        gene,
        geneHex: formatKolmogorovGene(gene),
        label: traits.tags[0] ?? traits.archetype,
        bundle,
        spawnPos: [spawn.position[0], spawn.position[1] + 0.06, spawn.position[2]],
        spawnRot: [0, spawn.yaw, 0],
        spawnS: spawn.spawnS,
        hasThrusters: bundle.propellers.length > 0,
        hullHalfHeightM: 0.55,
        totalJoints: bundle.bodies.filter((b) => !b.isKinematic && b.joint !== null).length,
      });
    }
    return entries;
  }, [genes, course, generation]);

  // Dispose replaced generation bundles cleanly
  const packRef = useRef<BuiltPackEntry[]>([]);
  useEffect(() => {
    packRef.current = pack;
    return () => {
      const old = pack;
      queueMicrotask(() => {
        if (packRef.current !== old) {
          for (const entry of old) disposeRigBundle(entry.bundle);
        }
      });
    };
  }, [pack]);

  const handleHeatComplete = useCallback(
    (fitness: Float32Array, bestDistM: number, bestGeneHex: string) => {
      setBestRecord((prev) =>
        bestDistM > prev.distM ? { distM: bestDistM, geneHex: bestGeneHex } : prev,
      );
      setGenes((prevGenes) => {
        const rng = mulberry32((courseSeed ^ (generation * 0x9e3779b1)) >>> 0);
        return breedNextGeneration(prevGenes, fitness, rng, {
          eliteCount: 2,
          immigrantCount: 1,
          tournamentK: 3,
          mutationRate: 0.12,
        });
      });
      setGeneration((g) => g + 1);
    },
    [courseSeed, generation],
  );

  const handleForceNextGen = useCallback(() => {
    const fallbackFit = new Float32Array(genes.length);
    for (let i = 0; i < genes.length; i++) fallbackFit[i] = genes.length - i;
    handleHeatComplete(fallbackFit, bestRecord.distM, bestRecord.geneHex);
  }, [genes.length, handleHeatComplete, bestRecord.distM, bestRecord.geneHex]);

  const leaderDistRef = useRef<HTMLSpanElement>(null);
  const heatTimerRef = useRef<HTMLSpanElement>(null);
  const boardRowsRef = useRef<HTMLDivElement>(null);
  const hudRefs = useMemo<EvoHudDomRefs>(
    () => ({ leaderDistRef, heatTimerRef, boardRowsRef }),
    [],
  );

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
        camera={{ fov: 52, near: 0.1, far: 900, position: [0, 8, -14] }}
      >
        <EvoLighting />
        <hemisphereLight args={["#dbeafe", "#475569", 0.95]} />
        <directionalLight
          position={[45, 70, -30]}
          intensity={1.7}
          color="#fff4de"
          castShadow={!IS_SOFTWARE_GL}
          shadow-mapSize={[2048, 2048]}
          shadow-camera-left={-65}
          shadow-camera-right={65}
          shadow-camera-top={65}
          shadow-camera-bottom={-65}
          shadow-camera-near={5}
          shadow-camera-far={220}
          shadow-bias={-0.0005}
        />

        <PhysicsWorld gravity={[0, -9.81, 0]}>
          <EvoPackSimulation
            course={course}
            pack={pack}
            generation={generation}
            focusSlot={focusSlot}
            hudRefs={hudRefs}
            onHeatComplete={handleHeatComplete}
          />
        </PhysicsWorld>
      </Canvas>

      {/* Top-Left Readout */}
      <div className="pointer-events-none fixed left-4 top-4 z-20 flex max-w-[92vw] flex-col gap-1">
        <div className="flex items-baseline gap-2.5 text-sm text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
          <span className="font-semibold tracking-tight">Kolmo Evolution</span>
          <span aria-hidden="true" className="text-white/40">·</span>
          <span className="font-mono text-xs text-amber-300">Gen {generation}</span>
          <span aria-hidden="true" className="text-white/40">·</span>
          <span className="font-mono text-xs text-white/85">
            Leader <span ref={leaderDistRef}>0.0 m</span>
          </span>
          <span aria-hidden="true" className="text-white/40">·</span>
          <span className="font-mono text-xs text-white/75">
            Heat <span ref={heatTimerRef}>{HEAT_DURATION_S}.0s</span>
          </span>
          {bestRecord.distM > 0 && (
            <>
              <span aria-hidden="true" className="text-white/40">·</span>
              <span className="font-mono text-xs text-emerald-300">
                Best {bestRecord.distM.toFixed(0)}m ({bestRecord.geneHex})
              </span>
            </>
          )}
        </div>
        <div
          ref={boardRowsRef}
          className="truncate font-mono text-[11px] tabular-nums text-white/80 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
        />
      </div>

      {/* Bottom Dock */}
      <div className="fixed bottom-4 left-1/2 z-20 flex max-w-[96vw] -translate-x-1/2 flex-wrap items-center justify-center gap-2.5 rounded-lg border border-white/12 bg-slate-950/92 px-3 py-2 text-xs shadow-lg">
        <div className="flex items-center gap-0.5 rounded-md bg-white/5 p-0.5">
          {BIOME_OPTIONS.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setBiome(b.id)}
              className={`cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium transition-colors ${
                biome === b.id ? "bg-white text-slate-950" : "text-slate-300 hover:text-white"
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleForceNextGen}
          className="cursor-pointer whitespace-nowrap rounded px-2 py-1 font-medium text-amber-300 hover:bg-white/10"
        >
          Breed Next Gen
        </button>

        <button
          type="button"
          onClick={() => setSeedNonce((n) => n + 1)}
          className="cursor-pointer whitespace-nowrap rounded px-2 py-1 font-medium text-slate-200 hover:bg-white/10 hover:text-white"
        >
          New Seed
        </button>

        <button
          type="button"
          onClick={() =>
            setFocusSlot((prev) => (prev === null ? 0 : prev + 1 >= PACK_SIZE ? null : prev + 1))
          }
          className="cursor-pointer whitespace-nowrap rounded px-2 py-1 font-medium text-slate-200 hover:bg-white/10 hover:text-white"
        >
          Cam: {focusSlot === null ? "Leader" : `Car #${focusSlot + 1}`}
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
          {onOpenMarina && (
            <button
              type="button"
              onClick={onOpenMarina}
              className="cursor-pointer whitespace-nowrap rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white"
            >
              Marina
            </button>
          )}
          <button
            type="button"
            aria-current="page"
            className="cursor-default whitespace-nowrap rounded bg-white px-2 py-1 text-xs font-medium text-slate-950"
          >
            Evolution Arena
          </button>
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
