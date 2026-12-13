import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./styles.css";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { damp3 } from "maath/easing";
import {
  Game,
  RoadRibbon,
  Terrain,
  computeBundleLowestTireY,
  computeSplineSpawnPose,
  type SurfaceSpawnPose,
} from "@pinkaphant/kolmo";
import {
  DERBY_PANEL_ROLES,
  STEER_PRESET_LABELS,
  TEN_IDENTICAL_TUNE_BYTES,
  TORQUE_PRESET_LABELS,
  TRACTION_PRESET_LABELS,
  breedNextGeneration,
  compileKolmogorovCarBundle,
  computeGauntletFitness,
  createInitialPopulation,
  decodeCurveLutByte,
  describeKolmogorovGene,
  exportKolmogorovCarGlb,
  formatKolmogorovGene,
  mutateTuneLineupAroundWinner,
  parseKolmogorovGene,
  unpackKolmogorovGene,
} from "@pinkaphant/kolmo/cars";
import {
  disposeKhrBundle,
  isLiveRapierBody,
  type KhrAssetBundle,
} from "@khr3/core";
import { KhrVehicle, type KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import { makeTerrain, roadFromPoints, type Road, type V3 } from "@khr3/roads";
import type { EcctrlVehicleHandle, VehicleInput } from "@pinkaphant/ecctrl/vehicle";

const GENE_POP_SIZE = 8;
const TUNE_POP_SIZE = 10;
const MAX_SLOTS = 10;
const DEFAULT_FROZEN_GENE = 0xbfa4d5ac;
const GAUNTLET_SEED = 314;
const GAUNTLET_SIZE_X = 96;
const GAUNTLET_SIZE_Z = 384;
const GAUNTLET_ROWS_Z = 192;
const GAUNTLET_COLS_X = 48;
const MAX_HEAT_SECONDS = 24;

type WorkbenchMode = "tune10" | "genes8";

function formatTuneByte(tuneByte: number): string {
  return `TUNE 0x${(tuneByte & 0xff).toString(16).toUpperCase().padStart(2, "0")}`;
}

function describeTuneByte(tuneByte: number): string {
  const { tune } = decodeCurveLutByte(tuneByte);
  const tq = TORQUE_PRESET_LABELS[tune.torqueIdx] ?? "Street";
  const st = STEER_PRESET_LABELS[tune.steerIdx] ?? "Progressive";
  const gr = TRACTION_PRESET_LABELS[tune.gripIdx] ?? "Radial";
  const sp = ["RWD", "AWD 30/70", "AWD 50/50", "FWD"][tune.splitIdx] ?? "RWD";
  return `${formatTuneByte(tuneByte)} · ${tq} · ${st} · ${sp} · ${gr}`;
}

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
  readonly tuneByte?: number;
  readonly hex: string;
  readonly label: string;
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
  leaderSlotOutRef,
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
  leaderSlotOutRef: React.RefObject<number>;
  vehicleRefs: React.RefObject<Array<EcctrlVehicleHandle | null>>;
  jointsRefs: React.RefObject<Array<KhrVehicleJointsHandle | null>>;
  clockRef: React.RefObject<HTMLSpanElement | null>;
  leaderRef: React.RefObject<HTMLSpanElement | null>;
  distRefs: React.RefObject<Array<HTMLSpanElement | null>>;
  fitRefs: React.RefObject<Array<HTMLSpanElement | null>>;
}) {
  const { world } = useRapier();

  const stateRef = useRef<{
    gen: number;
    elapsedS: number;
    completed: boolean;
    activeFocusSlot: number;
    cmds: VehicleInput[];
    joyLs: Array<{ x: number; y: number }>;
    progress: LiveSlotProgress[];
    camTarget: THREE.Vector3;
    camLook: THREE.Vector3;
    desiredCam: THREE.Vector3;
    desiredLook: THREE.Vector3;
    quat: THREE.Quaternion;
    fwd: THREE.Vector3;
    right: THREE.Vector3;
  } | null>(null);

  if (!stateRef.current || stateRef.current.gen !== generation || stateRef.current.progress.length !== slots.length) {
    stateRef.current = {
      gen: generation,
      elapsedS: 0,
      completed: false,
      activeFocusSlot: 0,
      cmds: Array.from(
        { length: slots.length },
        () => ({}) as Parameters<import("@pinkaphant/ecctrl/vehicle").EcctrlVehicleHandle["setMovement"]>[0],
      ),
      joyLs: Array.from({ length: slots.length }, () => ({ x: 0, y: 0 })),
      progress: slots.map((s) => ({
        startZ: s.pose.position[2],
        maxDistM: 0,
        peakTimeS: 0,
        stallSeconds: 0,
        intactRatio: 1,
        fitness: 0,
        prevVx: 0,
        prevVy: 0,
        prevVz: 0,
      })),
      camTarget: new THREE.Vector3(0, 8, -10),
      camLook: new THREE.Vector3(0, 2, 12),
      desiredCam: new THREE.Vector3(),
      desiredLook: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
      fwd: new THREE.Vector3(),
      right: new THREE.Vector3(),
    };
  }

  useFrame((_, rawDelta) => {
    const st = stateRef.current;
    if (!st || st.completed) return;
    const dt = world.timestep > 0 ? world.timestep : Math.min(Math.max(rawDelta, 0), 1 / 30);
    if (dt <= 0) return;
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
      if (!vh || !body || !isLiveRapierBody(world, body)) {
        stalledCount += 1;
        continue;
      }

      const pos = body.translation();
      const rot = body.rotation();
      const lv = body.linvel();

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

      // Identical deterministic spline-tracking driver input across all slots
      const lookS = Math.min(road.length, Math.max(0, pos.z + 14));
      const targetSample = road.at(lookS);
      const dx = targetSample.pos[0] - pos.x;
      const dz = Math.max(2, targetSample.pos[2] - pos.z);
      const aimLen = Math.hypot(dx, dz) || 1;
      const aimX = dx / aimLen;
      const aimZ = dz / aimLen;

      st.quat.set(rot.x, rot.y, rot.z, rot.w);
      st.fwd.set(0, 0, 1).applyQuaternion(st.quat);
      st.right.set(-1, 0, 0).applyQuaternion(st.quat);

      const steerErr = st.right.x * aimX + st.right.z * aimZ;
      const steerX = Math.max(-1, Math.min(1, steerErr * 2.35));
      const boostActive = slot.hasBoosters && (st.elapsedS % 3.2) < 1.35 && st.fwd.y > -0.25;

      const cmd = st.cmds[i]!;
      const joyL = st.joyLs[i]!;
      joyL.x = steerX;
      joyL.y = 1.0;
      cmd.forward = true;
      cmd.backward = false;
      cmd.steerLeft = steerX < -0.12;
      cmd.steerRight = steerX > 0.12;
      cmd.brake = false;
      cmd.boost = boostActive;
      cmd.throttleUp = boostActive;
      cmd.throttle = slot.hasBoosters ? (boostActive ? 1 : 0) : undefined;
      cmd.joystickL = joyL;
      vh.setMovement(cmd);
    }

    leaderSlotOutRef.current = bestSlot;
    st.activeFocusSlot = followLeaderRef.current ? bestSlot : selectedSlotRef.current;

    if (st.elapsedS >= MAX_HEAT_SECONDS || (st.elapsedS > 4.5 && stalledCount >= slots.length)) {
      st.completed = true;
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
    const focusVeh = vehicleRefs.current[focusIdx];
    const focusBody = focusVeh?.body;
    const hasCurrPose =
      Boolean(focusVeh) &&
      focusVeh!.currQuat.lengthSq() > 0.5 &&
      (focusVeh!.currPos.x !== 0 || focusVeh!.currPos.y !== 0 || focusVeh!.currPos.z !== 0);
    const p = hasCurrPose
      ? focusVeh!.currPos
      : focusBody && isLiveRapierBody(world, focusBody)
        ? focusBody.translation()
        : null;
    if (p) {
      st.desiredLook.set(p.x, p.y + 1.1, p.z + 3.5);
      st.desiredCam.set(p.x - 4.5, p.y + 5.2, p.z - 11.5);
      damp3(st.camTarget, st.desiredCam, 0.22, delta);
      damp3(st.camLook, st.desiredLook, 0.16, delta);
      state.camera.position.copy(st.camTarget);
      state.camera.lookAt(st.camLook);
    }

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
      leaderRef.current.textContent = `${slots[leaderSlot]!.label} (${maxFit.toFixed(1)})`;
    }
  });

  return null;
}

export default function App() {
  const course = useMemo(() => buildGauntletCourse(), []);

  const [mode, setMode] = useState<WorkbenchMode>("tune10");
  const [generation, setGeneration] = useState(1);
  const [frozenGene, setFrozenGene] = useState<number>(DEFAULT_FROZEN_GENE);
  const [tuneBytes, setTuneBytes] = useState<Uint8Array>(() => new Uint8Array(TEN_IDENTICAL_TUNE_BYTES));
  const [keptTuneByte, setKeptTuneByte] = useState<number>(TEN_IDENTICAL_TUNE_BYTES[0]!);
  const [genes, setGenes] = useState<Uint32Array>(() => createInitialPopulation(GAUNTLET_SEED, GENE_POP_SIZE));
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState<1 | 2 | 4>(1);
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [followLeader, setFollowLeader] = useState(true);
  const [hexInput, setHexInput] = useState("0xBFA4D5AC");
  const [injectError, setInjectError] = useState("");
  const [queuedGenes, setQueuedGenes] = useState<number[]>([]);
  const [dockOpen, setDockOpen] = useState<boolean>(() => (typeof window !== "undefined" ? window.innerWidth >= 768 : true));

  const selectedSlotRef = useRef(selectedSlot);
  selectedSlotRef.current = selectedSlot;
  const followLeaderRef = useRef(followLeader);
  followLeaderRef.current = followLeader;
  const leaderSlotOutRef = useRef(0);

  const vehicleRefs = useRef<Array<EcctrlVehicleHandle | null>>(Array.from({ length: MAX_SLOTS }, () => null));
  const jointsRefs = useRef<Array<KhrVehicleJointsHandle | null>>(Array.from({ length: MAX_SLOTS }, () => null));
  const clockRef = useRef<HTMLSpanElement>(null);
  const leaderRef = useRef<HTMLSpanElement>(null);
  const distRefs = useRef<Array<HTMLSpanElement | null>>(Array.from({ length: MAX_SLOTS }, () => null));
  const fitRefs = useRef<Array<HTMLSpanElement | null>>(Array.from({ length: MAX_SLOTS }, () => null));

  const slots = useMemo<CompiledSlot[]>(() => {
    const out: CompiledSlot[] = [];
    if (mode === "tune10") {
      // 10-Identical-Cars Experiment: frozen mesh, colliders, mass, course & inputs — vary ONLY Ecctrl CurveLUT tuneByte
      const bp = unpackKolmogorovGene(frozenGene);
      for (let i = 0; i < tuneBytes.length; i++) {
        const tb = tuneBytes[i]! & 0xff;
        const bundle = compileKolmogorovCarBundle(frozenGene, { tuneByte: tb, armorScale: 0.95 });
        const laneCol = i % 2 === 0 ? -2.8 : 2.8;
        const rowZ = 6 + Math.floor(i / 2) * 7.2;
        const contactPlaneY = computeBundleLowestTireY(bundle);
        const pose = computeSplineSpawnPose(course.road, rowZ, laneCol, contactPlaneY, 0.05);
        out.push({
          slot: i,
          gene: frozenGene,
          tuneByte: tb,
          hex: formatKolmogorovGene(frozenGene),
          label: formatTuneByte(tb),
          desc: `${describeTuneByte(tb)} · FROZEN ${formatKolmogorovGene(frozenGene)}`,
          bundle,
          pose,
          hasBoosters: bp.addThrusters,
        });
      }
      return out;
    }

    for (let i = 0; i < genes.length; i++) {
      const gene = genes[i]! >>> 0;
      const bp = unpackKolmogorovGene(gene);
      const bundle = compileKolmogorovCarBundle(gene, { armorScale: 0.85 });
      const laneCol = i % 2 === 0 ? -2.8 : 2.8;
      const rowZ = 6 + Math.floor(i / 2) * 7.5;
      const contactPlaneY = computeBundleLowestTireY(bundle);
      const pose = computeSplineSpawnPose(course.road, rowZ, laneCol, contactPlaneY, 0.05);
      const hex = formatKolmogorovGene(gene);
      out.push({
        slot: i,
        gene,
        hex,
        label: hex,
        desc: describeKolmogorovGene(gene),
        bundle,
        pose,
        hasBoosters: bp.addThrusters,
      });
    }
    return out;
  }, [mode, frozenGene, tuneBytes, genes, course.road]);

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
      if (mode === "tune10") {
        let bestIdx = 0;
        let bestFit = -Infinity;
        for (let i = 0; i < fitness.length; i++) {
          if ((fitness[i] ?? 0) > bestFit) {
            bestFit = fitness[i] ?? 0;
            bestIdx = i;
          }
        }
        const winnerByte = tuneBytes[bestIdx] ?? keptTuneByte;
        setKeptTuneByte(winnerByte);
        setTuneBytes(mutateTuneLineupAroundWinner(winnerByte, GAUNTLET_SEED + generation * 977, TUNE_POP_SIZE));
        setGeneration((g) => g + 1);
        return;
      }
      const { nextGenes } = breedNextGeneration(genes, fitness, GAUNTLET_SEED + generation * 977, {
        eliteCount: 2,
        immigrantCount: 2,
        injectedGenes: queuedGenes,
      });
      setQueuedGenes([]);
      setGenes(nextGenes);
      setGeneration((g) => g + 1);
    },
    [mode, tuneBytes, keptTuneByte, genes, generation, queuedGenes],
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

  const handleKeepWinningTune = () => {
    const pickIdx = followLeader ? leaderSlotOutRef.current : selectedSlot;
    const winnerSlot = slots[pickIdx] ?? slots[0];
    const winnerByte = winnerSlot?.tuneByte ?? keptTuneByte;
    setKeptTuneByte(winnerByte);
    setSelectedSlot(0);
    setFollowLeader(true);
    setTuneBytes(mutateTuneLineupAroundWinner(winnerByte, GAUNTLET_SEED + generation * 131, TUNE_POP_SIZE));
    setGeneration((g) => g + 1);
  };

  const handleInject = () => {
    const parsed = parseKolmogorovGene(hexInput);
    if (parsed === null) {
      setInjectError("Enter a valid 32-bit hex gene (0x00000000..0xFFFFFFFF).");
      return;
    }
    setInjectError("");
    if (mode === "tune10") {
      setFrozenGene(parsed);
      setGeneration((g) => g + 1);
      return;
    }
    const next = new Uint32Array(genes);
    next[Math.min(selectedSlot, next.length - 1)] = parsed;
    setQueuedGenes((prev) => [parsed, ...prev.slice(0, 1)]);
    setGenes(next);
    setFollowLeader(false);
  };

  const handleExportGlb = async () => {
    const target = slots[selectedSlot] ?? slots[0];
    if (!target) return;
    const bytes = await exportKolmogorovCarGlb(
      target.gene,
      target.tuneByte !== undefined ? { tuneByte: target.tuneByte } : {},
    );
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const suffix = target.tuneByte !== undefined ? `-tune-0x${target.tuneByte.toString(16).padStart(2, "0")}` : "";
    const filename = `kolmo-${target.hex}${suffix}.glb`;
    const file =
      typeof File === "function"
        ? new File([copy.buffer], filename, { type: "model/gltf-binary" })
        : new Blob([copy.buffer], { type: "model/gltf-binary" });
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.style.display = "none";
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  const activeSpec = slots[selectedSlot] ?? slots[0];

  return (
    <>
      <div className="evo-stage">
        <Game skybox="dusk" timeScale={paused ? 0 : speed} cameraRig={false} dropSpawn={false}>
          <Terrain
            heights={course.heights}
            segments={[GAUNTLET_ROWS_Z, GAUNTLET_COLS_X]}
            size={[GAUNTLET_SIZE_X, GAUNTLET_SIZE_Z]}
            position={course.terrainPos}
            color="#444b3e"
          />
          <RoadRibbon road={course.road} />
          <GauntletRunner
            key={`runner-${mode}-${generation}`}
            generation={generation}
            road={course.road}
            slots={slots}
            selectedSlotRef={selectedSlotRef}
            followLeaderRef={followLeaderRef}
            leaderSlotOutRef={leaderSlotOutRef}
            vehicleRefs={vehicleRefs}
            jointsRefs={jointsRefs}
            clockRef={clockRef}
            leaderRef={leaderRef}
            distRefs={distRefs}
            fitRefs={fitRefs}
          />
          {slots.map((slot, idx) => (
            <KhrVehicle
              key={`gen-${mode}-${generation}-slot-${slot.slot}-${slot.label}`}
              bundle={slot.bundle}
              position={slot.pose.position}
              quaternion={slot.pose.quaternion}
              waterConfig={slot.hasBoosters ? { airThrustScale: 1 } : undefined}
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
        <span className="evo-label">MODE</span>
        <span className="evo-val">{mode === "tune10" ? "10-CAR TUNE" : "8-CAR GENE"}</span>
        <span className="evo-sep" />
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
          {slots[0]?.label ?? "0x00"}
        </span>
        <span className="evo-sep" />
        <button
          type="button"
          className="evo-btn"
          onClick={() => setDockOpen((o) => !o)}
          aria-expanded={dockOpen}
        >
          {dockOpen ? "✕ HIDE DOCK" : "DOCK ▾"}
        </button>
      </div>

      {dockOpen ? (
      <aside className="evo-dock" aria-label="Evolution CAD Dock">
        <div className="evo-dock-section">
          <div className="evo-controls">
            <button
              type="button"
              className={mode === "tune10" ? "evo-btn active" : "evo-btn"}
              onClick={() => {
                setMode("tune10");
                setSelectedSlot(0);
                setGeneration((g) => g + 1);
              }}
            >
              10x TUNE RACE
            </button>
            <button
              type="button"
              className={mode === "genes8" ? "evo-btn active" : "evo-btn"}
              onClick={() => {
                setMode("genes8");
                setSelectedSlot(0);
                setGeneration((g) => g + 1);
              }}
            >
              8x BODY GENES
            </button>
            {mode === "tune10" ? (
              <button type="button" className="evo-btn primary" onClick={handleKeepWinningTune}>
                KEEP WINNING TUNE
              </button>
            ) : null}
          </div>
          <div className="evo-controls" style={{ marginTop: 6 }}>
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
              <span className="evo-gene">{slot.label}</span>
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
              {mode === "tune10" ? "FREEZE HEX" : "INJECT HEX"}
            </button>
            <button type="button" className="evo-btn primary" onClick={() => void handleExportGlb()}>
              EXPORT .GLB
            </button>
          </div>
          {injectError ? <div className="evo-error">{injectError}</div> : null}
        </div>
      </aside>
      ) : null}
    </>
  );
}
