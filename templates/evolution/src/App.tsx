import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useBeforePhysicsStep } from "@react-three/rapier";
import { damp3 } from "maath/easing";
import {
  Game,
  RoadRibbon,
  Terrain,
  computeSplineSpawnPose,
  createEmptyVehicleCmd,
  type SurfaceSpawnPose,
} from "@pinkaphant/kolmo";
import {
  DERBY_PANEL_ROLES,
  breedNextGeneration,
  compileKolmogorovCarBundle,
  computeGauntletFitness,
  createInitialPopulation,
  describeKolmogorovGene,
  exportKolmogorovCarGlb,
  formatKolmogorovGene,
  parseKolmogorovGene,
  unpackKolmogorovGene,
} from "@pinkaphant/kolmo/cars";
import {
  disposeKhrBundle,
  isLiveRapierBody,
  type KhrAssetBundle,
} from "@khr3/core";
import { KhrVehicle, type KhrVehicleJointsHandle } from "@khr3/core/vehicle";
import { makeTerrain, roadFromPoints, type Road, type V3 } from "@khr3/roads";
import type { EcctrlVehicleHandle, VehicleInput } from "@pinkaphant/ecctrl/vehicle";

const POP_SIZE = 8;
const GAUNTLET_SEED = 314;
const GAUNTLET_SIZE_X = 96;
const GAUNTLET_SIZE_Z = 384;
const GAUNTLET_ROWS_Z = 192;
const GAUNTLET_COLS_X = 48;
const MAX_HEAT_SECONDS = 24;

/**
 * Builds a progressive `340 m` `+Z` climb, mogul rhythm section, and jump ramp spline on `@khr3/roads`.
 */
function buildGauntletCourse(): {
  readonly road: Road;
  readonly heights: Float32Array;
  readonly terrainPos: [number, number, number];
} {
  const pts: V3[] = [];
  const zMin = -24;
  const zMax = 336;
  for (let z = zMin; z <= zMax; z += 12) {
    const progress = Math.max(0, (z - 0) / 320);
    const climb = progress * progress * 34;
    const mogulAmp = progress < 0.12 ? 0 : Math.min(2.4, progress * 3.1);
    const moguls = mogulAmp * Math.sin(z * 0.19) + mogulAmp * 0.45 * Math.cos(z * 0.37);
    const swayX = 5.5 * Math.sin(z * 0.032) * Math.min(1, progress * 1.8);
    pts.push([swayX, 1.5 + climb + moguls, z]);
  }

  const road = roadFromPoints(pts, 7.5, 2.0);
  const land = makeTerrain(GAUNTLET_SEED, road, {
    amplitude: 9,
    noise: { wavelength: 96, octaves: 3, gain: 0.5, lacunarity: 2 },
    maxSlope: 0.58,
    minShoulder: 8,
    verge: 3.5,
  });

  const originX = -GAUNTLET_SIZE_X * 0.5;
  const originZ = -32;
  const heights = new Float32Array((GAUNTLET_ROWS_Z + 1) * (GAUNTLET_COLS_X + 1));
  const strideZ = GAUNTLET_ROWS_Z + 1;
  for (let col = 0; col <= GAUNTLET_COLS_X; col++) {
    const x = originX + (col / GAUNTLET_COLS_X) * GAUNTLET_SIZE_X;
    const base = col * strideZ;
    for (let row = 0; row <= GAUNTLET_ROWS_Z; row++) {
      const z = originZ + (row / GAUNTLET_ROWS_Z) * GAUNTLET_SIZE_Z;
      heights[base + row] = land.height(x, z);
    }
  }

  return {
    road,
    heights,
    terrainPos: [0, 0, originZ + GAUNTLET_SIZE_Z * 0.5],
  };
}

interface CompiledSlot {
  readonly slot: number;
  readonly gene: number;
  readonly hex: string;
  readonly desc: string;
  readonly bundle: KhrAssetBundle;
  readonly pose: SurfaceSpawnPose;
  readonly hasBoosters: boolean;
}

interface LiveSlotProgress {
  startZ: number;
  maxDistM: number;
  peakTimeS: number;
  stallSeconds: number;
  intactRatio: number;
  fitness: number;
  prevVx: number;
  prevVy: number;
  prevVz: number;
}

function GauntletRunner({
  generation,
  road,
  slots,
  selectedSlotRef,
  followLeaderRef,
  vehicleRefs,
  jointsRefs,
  clockRef,
  leaderRef,
  distRefs,
  fitRefs,
}: {
  generation: number;
  road: Road;
  slots: readonly CompiledSlot[];
  selectedSlotRef: React.RefObject<number>;
  followLeaderRef: React.RefObject<boolean>;
  vehicleRefs: React.RefObject<Array<EcctrlVehicleHandle | null>>;
  jointsRefs: React.RefObject<Array<KhrVehicleJointsHandle | null>>;
  clockRef: React.RefObject<HTMLSpanElement | null>;
  leaderRef: React.RefObject<HTMLSpanElement | null>;
  distRefs: React.RefObject<Array<HTMLSpanElement | null>>;
  fitRefs: React.RefObject<Array<HTMLSpanElement | null>>;
}) {
  const stateRef = useRef<{
    generation: number;
    elapsedS: number;
    bred: boolean;
    progress: LiveSlotProgress[];
    cmd: VehicleInput;
    quat: THREE.Quaternion;
    fwd: THREE.Vector3;
    camTarget: THREE.Vector3;
    camLook: THREE.Vector3;
    desiredCam: THREE.Vector3;
    desiredLook: THREE.Vector3;
    activeFocusSlot: number;
  } | null>(null);

  if (stateRef.current === null || stateRef.current.generation !== generation) {
    stateRef.current = {
      generation,
      elapsedS: 0,
      bred: false,
      progress: slots.map((s) => ({
        startZ: s.pose.position[2],
        maxDistM: 0,
        peakTimeS: 0.5,
        stallSeconds: 0,
        intactRatio: 1,
        fitness: 5,
        prevVx: 0,
        prevVy: 0,
        prevVz: 0,
      })),
      cmd: createEmptyVehicleCmd(false),
      quat: new THREE.Quaternion(),
      fwd: new THREE.Vector3(),
      camTarget: new THREE.Vector3(0, 8, -14),
      camLook: new THREE.Vector3(0, 2, 12),
      desiredCam: new THREE.Vector3(),
      desiredLook: new THREE.Vector3(),
      activeFocusSlot: 0,
    };
  }

  useBeforePhysicsStep((world) => {
    const st = stateRef.current;
    if (!st || st.bred) return;
    const dt = world.timestep > 0 ? world.timestep : 0.016;
    st.elapsedS += dt;

    let stalledCount = 0;
    let bestSlot = 0;
    let bestFit = -Infinity;

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      const vh = vehicleRefs.current[i];
      const jh = jointsRefs.current[i];
      const prog = st.progress[i]!;
      const body = vh?.body;
      if (!vh || !body || !isLiveRapierBody(world, body)) continue;

      const pos = body.translation();
      const rot = body.rotation();
      const lv = body.linvel();

      // Route hard landing / collision impulses into KHR breakaway panels
      const dv = Math.hypot(lv.x - prog.prevVx, Math.max(0, Math.abs(lv.y - prog.prevVy) - 9.81 * dt * 2), lv.z - prog.prevVz);
      prog.prevVx = lv.x;
      prog.prevVy = lv.y;
      prog.prevVz = lv.z;
      const impNs = dv * Math.max(600, body.mass());
      if (impNs > 380 && jh) {
        for (let r = 0; r < DERBY_PANEL_ROLES.length; r++) {
          const rt = jh.getJointRuntime(DERBY_PANEL_ROLES[r]!);
          if (rt && !rt.detached) {
            rt.applyImpactImpulse(impNs * 0.48);
          }
        }
      }

      let intact: number = DERBY_PANEL_ROLES.length;
      if (jh) {
        intact = 0;
        for (let r = 0; r < DERBY_PANEL_ROLES.length; r++) {
          if (!jh.getJointRuntime(DERBY_PANEL_ROLES[r]!)?.detached) intact += 1;
        }
      }
      prog.intactRatio = intact / DERBY_PANEL_ROLES.length;

      const distM = Math.max(0, pos.z - prog.startZ);
      if (distM > prog.maxDistM + 0.25) {
        prog.maxDistM = distM;
        prog.peakTimeS = st.elapsedS;
        prog.stallSeconds = 0;
      } else {
        prog.stallSeconds += dt;
      }
      if (prog.stallSeconds > 4.2 || pos.y < -12) {
        stalledCount += 1;
      }

      prog.fitness = computeGauntletFitness({
        maxDistM: prog.maxDistM,
        peakTimeS: prog.peakTimeS,
        intactRatio: prog.intactRatio,
      });

      if (prog.fitness > bestFit) {
        bestFit = prog.fitness;
        bestSlot = i;
      }

      // Deterministic spline-tracking throttle + steering + periodic 6DOF boost bursts
      const lookS = Math.min(road.length, Math.max(0, pos.z + 14));
      const targetSample = road.at(lookS);
      const dx = targetSample.pos[0] - pos.x;
      const dz = Math.max(2, targetSample.pos[2] - pos.z);
      const aimLen = Math.hypot(dx, dz) || 1;
      const aimX = dx / aimLen;
      const aimZ = dz / aimLen;

      st.quat.set(rot.x, rot.y, rot.z, rot.w);
      st.fwd.set(0, 0, 1).applyQuaternion(st.quat);
      const fLen = Math.hypot(st.fwd.x, st.fwd.z) || 1;
      const fx = st.fwd.x / fLen;
      const fz = st.fwd.z / fLen;
      const cross = fx * aimZ - fz * aimX;

      const boostPulse = slot.hasBoosters && Math.floor(st.elapsedS * 1.5 + i * 0.35) % 3 === 0;
      const cmd = st.cmd;
      cmd.forward = true;
      cmd.backward = false;
      cmd.steerLeft = cross < -0.045;
      cmd.steerRight = cross > 0.045;
      cmd.brake = false;
      cmd.throttle = slot.hasBoosters ? (boostPulse ? 1 : 0) : undefined;
      cmd.throttleUp = boostPulse;
      cmd.boost = boostPulse;
      if (cmd.joystickL) {
        cmd.joystickL.x = 0;
        cmd.joystickL.y = 0;
      }
      if (cmd.joystickR) {
        cmd.joystickR.x = 0;
        cmd.joystickR.y = 0;
      }
      vh.setMovement(cmd);
    }

    st.activeFocusSlot = followLeaderRef.current ? bestSlot : selectedSlotRef.current;

    if (st.elapsedS >= MAX_HEAT_SECONDS || (st.elapsedS > 5 && stalledCount >= slots.length)) {
      st.bred = true;
      const fitness = new Float32Array(slots.length);
      for (let i = 0; i < slots.length; i++) {
        fitness[i] = st.progress[i]!.fitness;
      }
      window.dispatchEvent(new CustomEvent("kolmo:evo-complete", { detail: fitness }));
    }
  });

  useFrame((state, rawDelta) => {
    const st = stateRef.current;
    if (!st) return;
    const delta = Math.min(rawDelta, 0.1);

    const focusIdx = Math.max(0, Math.min(slots.length - 1, st.activeFocusSlot));
    const focusBody = vehicleRefs.current[focusIdx]?.body;
    if (focusBody) {
      const p = focusBody.translation();
      st.desiredLook.set(p.x, p.y + 1.1, p.z + 3.5);
      st.desiredCam.set(p.x - 4.5, p.y + 5.2, p.z - 11.5);
      damp3(st.camTarget, st.desiredCam, 0.22, delta);
      damp3(st.camLook, st.desiredLook, 0.16, delta);
      state.camera.position.copy(st.camTarget);
      state.camera.lookAt(st.camLook);
    }

    // Mutate tabular-nums DOM refs directly at display refresh rate — zero React state updates!
    if (clockRef.current) {
      clockRef.current.textContent = `${st.elapsedS.toFixed(1)}s / ${MAX_HEAT_SECONDS}s`;
    }
    let leaderSlot = 0;
    let maxFit = -Infinity;
    for (let i = 0; i < slots.length; i++) {
      const prog = st.progress[i]!;
      const dEl = distRefs.current[i];
      if (dEl) dEl.textContent = `${prog.maxDistM.toFixed(1)}m`;
      const fEl = fitRefs.current[i];
      if (fEl) fEl.textContent = prog.fitness.toFixed(1);
      if (prog.fitness > maxFit) {
        maxFit = prog.fitness;
        leaderSlot = i;
      }
    }
    if (leaderRef.current && slots[leaderSlot]) {
      leaderRef.current.textContent = `${slots[leaderSlot]!.hex} (${maxFit.toFixed(1)})`;
    }
  });

  return null;
}

export default function App() {
  const course = useMemo(() => buildGauntletCourse(), []);

  const [generation, setGeneration] = useState(1);
  const [genes, setGenes] = useState<Uint32Array>(() => createInitialPopulation(GAUNTLET_SEED, POP_SIZE));
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState<1 | 2 | 4>(1);
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [followLeader, setFollowLeader] = useState(true);
  const [hexInput, setHexInput] = useState("0xBFA4D5AC");
  const [injectError, setInjectError] = useState("");
  const [queuedGenes, setQueuedGenes] = useState<number[]>([]);

  const selectedSlotRef = useRef(selectedSlot);
  selectedSlotRef.current = selectedSlot;
  const followLeaderRef = useRef(followLeader);
  followLeaderRef.current = followLeader;

  const vehicleRefs = useRef<Array<EcctrlVehicleHandle | null>>(Array.from({ length: POP_SIZE }, () => null));
  const jointsRefs = useRef<Array<KhrVehicleJointsHandle | null>>(Array.from({ length: POP_SIZE }, () => null));
  const clockRef = useRef<HTMLSpanElement>(null);
  const leaderRef = useRef<HTMLSpanElement>(null);
  const distRefs = useRef<Array<HTMLSpanElement | null>>(Array.from({ length: POP_SIZE }, () => null));
  const fitRefs = useRef<Array<HTMLSpanElement | null>>(Array.from({ length: POP_SIZE }, () => null));

  const slots = useMemo<CompiledSlot[]>(() => {
    const out: CompiledSlot[] = [];
    for (let i = 0; i < genes.length; i++) {
      const gene = genes[i]! >>> 0;
      const bp = unpackKolmogorovGene(gene);
      const bundle = compileKolmogorovCarBundle(gene, { armorScale: 0.85 });
      const laneCol = i % 2 === 0 ? -2.8 : 2.8;
      const rowZ = 6 + Math.floor(i / 2) * 7.5;
      const contactPlaneY = -(2 * bp.tireRadiusM);
      const pose = computeSplineSpawnPose(course.road, rowZ, laneCol, contactPlaneY, 0.05);
      out.push({
        slot: i,
        gene,
        hex: formatKolmogorovGene(gene),
        desc: describeKolmogorovGene(gene),
        bundle,
        pose,
        hasBoosters: bp.addThrusters,
      });
    }
    return out;
  }, [genes, course.road]);

  // StrictMode-safe microtask disposal of compiled KHR car bundles when advancing generations
  const mountsRef = useRef(0);
  useEffect(() => {
    mountsRef.current += 1;
    return () => {
      mountsRef.current -= 1;
      queueMicrotask(() => {
        if (mountsRef.current === 0) {
          for (const s of slots) {
            disposeKhrBundle(s.bundle, { disposeTemplate: true });
          }
        }
      });
    };
  }, [slots]);

  const advanceGeneration = useCallback(
    (fitness: Float32Array) => {
      const { nextGenes } = breedNextGeneration(genes, fitness, GAUNTLET_SEED + generation * 977, {
        eliteCount: 2,
        immigrantCount: 2,
        injectedGenes: queuedGenes,
      });
      setQueuedGenes([]);
      setGenes(nextGenes);
      setGeneration((g) => g + 1);
    },
    [genes, generation, queuedGenes],
  );

  useEffect(() => {
    const onComplete = (event: Event) => {
      const fitness = (event as CustomEvent<Float32Array>).detail;
      if (fitness instanceof Float32Array) {
        advanceGeneration(fitness);
      }
    };
    window.addEventListener("kolmo:evo-complete", onComplete);
    return () => window.removeEventListener("kolmo:evo-complete", onComplete);
  }, [advanceGeneration]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code === "Space" && tag !== "BUTTON" && !e.repeat) {
        e.preventDefault();
        setPaused((p) => !p);
      } else if (e.code === "Digit1") {
        setSpeed(1);
      } else if (e.code === "Digit2") {
        setSpeed(2);
      } else if (e.code === "Digit4") {
        setSpeed(4);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleInject = () => {
    const parsed = parseKolmogorovGene(hexInput);
    if (parsed === null) {
      setInjectError("Enter a valid 32-bit hex gene (0x00000000..0xFFFFFFFF).");
      return;
    }
    setInjectError("");
    const next = new Uint32Array(genes);
    next[selectedSlot] = parsed;
    setQueuedGenes((prev) => [parsed, ...prev.slice(0, 1)]);
    setGenes(next);
    setFollowLeader(false);
  };

  const handleExportGlb = async () => {
    const target = slots[selectedSlot] ?? slots[0];
    if (!target) return;
    const bytes = await exportKolmogorovCarGlb(target.gene);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: "model/gltf-binary" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `kolmo-${target.hex}.glb`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeSpec = slots[selectedSlot] ?? slots[0];

  return (
    <>
      <div className="evo-stage">
        <Game skybox="dusk" timeScale={paused ? 0 : speed}>
          <Terrain
            heights={course.heights}
            segments={[GAUNTLET_ROWS_Z, GAUNTLET_COLS_X]}
            size={[GAUNTLET_SIZE_X, GAUNTLET_SIZE_Z]}
            position={course.terrainPos}
            color="#444b3e"
          />
          <RoadRibbon road={course.road} />
          <GauntletRunner
            key={`runner-${generation}`}
            generation={generation}
            road={course.road}
            slots={slots}
            selectedSlotRef={selectedSlotRef}
            followLeaderRef={followLeaderRef}
            vehicleRefs={vehicleRefs}
            jointsRefs={jointsRefs}
            clockRef={clockRef}
            leaderRef={leaderRef}
            distRefs={distRefs}
            fitRefs={fitRefs}
          />
          {slots.map((slot, idx) => (
            <KhrVehicle
              key={`gen-${generation}-slot-${slot.slot}-${slot.hex}`}
              bundle={slot.bundle}
              position={slot.pose.position}
              quaternion={slot.pose.quaternion}
              waterConfig={slot.hasBoosters ? { airThrustScale: 1 } : undefined}
              flightConfig={slot.hasBoosters ? { controlMode: "6DOF", rateP: 0, baseControlTorque: 0, linearDamping6DOF: 0 } : undefined}
              vehicleRef={(h) => {
                vehicleRefs.current[idx] = h;
              }}
              jointsRef={(jh) => {
                jointsRefs.current[idx] = jh;
              }}
            />
          ))}
        </Game>
      </div>

      <div className="evo-topbar">
        <span className="evo-label">GEN</span>
        <span className="evo-val">{String(generation).padStart(3, "0")}</span>
        <span className="evo-sep" />
        <span className="evo-label">HEAT</span>
        <span ref={clockRef} className="evo-cyan">
          0.0s / 24s
        </span>
        <span className="evo-sep" />
        <span className="evo-label">LEADER</span>
        <span ref={leaderRef} className="evo-val">
          {slots[0]?.hex ?? "0x00000000"}
        </span>
      </div>

      <aside className="evo-dock" aria-label="Evolution CAD Dock">
        <div className="evo-dock-section">
          <div className="evo-controls">
            <button type="button" className={paused ? "evo-btn active" : "evo-btn"} onClick={() => setPaused((p) => !p)}>
              {paused ? "RESUME [SPACE]" : "PAUSE [SPACE]"}
            </button>
            {([1, 2, 4] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={speed === s ? "evo-btn active" : "evo-btn"}
                onClick={() => setSpeed(s)}
              >
                {s}x
              </button>
            ))}
            <button
              type="button"
              className={followLeader ? "evo-btn active" : "evo-btn"}
              onClick={() => setFollowLeader((f) => !f)}
            >
              {followLeader ? "CAM: LEADER" : `CAM: #${selectedSlot + 1}`}
            </button>
          </div>
        </div>

        <div className="evo-standings" role="listbox" aria-label="Population genomes">
          {slots.map((slot, idx) => (
            <button
              key={slot.slot}
              type="button"
              role="option"
              aria-selected={selectedSlot === idx}
              className={selectedSlot === idx ? "evo-row selected" : "evo-row"}
              onClick={() => {
                setSelectedSlot(idx);
                setFollowLeader(false);
                setHexInput(slot.hex);
              }}
            >
              <span className="evo-slot">#{idx + 1}</span>
              <span className="evo-gene">{slot.hex}</span>
              <span
                ref={(el) => {
                  distRefs.current[idx] = el;
                }}
                className="evo-dist"
              >
                0.0m
              </span>
              <span
                ref={(el) => {
                  fitRefs.current[idx] = el;
                }}
                className="evo-fit"
              >
                0.0
              </span>
            </button>
          ))}
        </div>

        <div className="evo-dock-section">
          <div className="evo-spec">{activeSpec ? activeSpec.desc : ""}</div>
        </div>

        <div className="evo-dock-section">
          <div className="evo-inject">
            <input
              type="text"
              className="evo-input"
              aria-label="32-bit Kolmogorov hex gene"
              value={hexInput}
              onChange={(e) => setHexInput(e.target.value)}
              placeholder="0xBFA4D5AC"
            />
            <button type="button" className="evo-btn" onClick={handleInject}>
              INJECT HEX
            </button>
            <button type="button" className="evo-btn primary" onClick={() => void handleExportGlb()}>
              EXPORT .GLB
            </button>
          </div>
          {injectError ? <div className="evo-error">{injectError}</div> : null}
        </div>
      </aside>
    </>
  );
}
