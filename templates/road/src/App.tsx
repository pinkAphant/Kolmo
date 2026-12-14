import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { batch, effect, signal, type Signal } from "@preact/signals-core";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  ActorTrait,
  BreakableJunk,
  Game,
  Hud,
  PilotLink,
  Radar,
  RoadRibbon,
  Settlement,
  Terrain,
  Firearm,
  Toolgun,
  Vehicle,
  VehicleTrait,
  computeBundleLowestTireY,
  computeSplineSpawnPose,
  kolmoActions,
  radarFootprintsFromBatches,
  radarRoadFromSpline,
  readPilotTelemetry,
  settlementShoulderWidth,
  heightWithHousePads,
  housePadsFromBuildings,
  useKolmogorovRecipeBundle,
  useWorld,
  type EcctrlHandle,
  type EcctrlVehicleHandle,
  type KolmoRoadLike,
  type PilotLiveTelemetry,
  type SurfaceSpawnPose,
} from "@pinkaphant/kolmo";
import { instanceBatches, planSettlement } from "@khr3/c12";
import { makeTerrain, roadFromPoints, sampleRapierHeightfield, type V3 } from "@khr3/roads";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";

const RIVAL2_RECIPE = {
  archetype: "car-4door-trunk",
  finish: "factory-gloss",
  bodyColorHex: "#2563eb",
  drivetrain: "awd",
  lengthM: 4.52,
  widthM: 1.8,
  hoodLenM: 1.24,
  cabLenM: 1.88,
  rearLenM: 1.4,
  beltlineY: 0.88,
  roofY: 1.4,
  tireRadius: 0.33,
  tireWidth: 0.23,
  engineHp: 380,
  wheelPreset: "five-spoke",
} as const satisfies Exclude<Parameters<typeof useKolmogorovRecipeBundle>[0], string>;

interface SpeedwaySignals {
  readonly pos: Signal<number>;
  readonly lap: Signal<number>;
  readonly lapTime: Signal<string>;
}

interface GridSlotSpec {
  readonly id: string;
  readonly label: string;
  readonly startS: number;
  readonly laneOffset: number;
  readonly pose: SurfaceSpawnPose;
}

interface CarRaceProgress {
  s: number;
  sampleIdx: number;
  lap: number;
  totalProgress: number;
}

function projectRoadArcS(
  road: KolmoRoadLike,
  x: number,
  z: number,
  prevIdx: number,
): { s: number; sampleIdx: number } {
  const samples = road.samples;
  if (!samples || samples.length < 2) {
    return { s: 0, sampleIdx: 0 };
  }
  const n = samples.length;
  let bestIdx = 0;
  let bestDistSq = Infinity;

  if (prevIdx >= 0 && prevIdx < n) {
    const windowRadius = 24;
    for (let d = -windowRadius; d <= windowRadius; d++) {
      const idx = (prevIdx + d + n) % n;
      const p = samples[idx]!.pos;
      const dx = p[0] - x;
      const dz = p[2] - z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestIdx = idx;
      }
    }
  }

  if (bestDistSq > 256) {
    bestDistSq = Infinity;
    for (let idx = 0; idx < n; idx++) {
      const p = samples[idx]!.pos;
      const dx = p[0] - x;
      const dz = p[2] - z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestIdx = idx;
      }
    }
  }

  const cur = samples[bestIdx]!;
  const nextIdx = (bestIdx + 1) % n;
  const next = samples[nextIdx]!;
  const sx = next.pos[0] - cur.pos[0];
  const sz = next.pos[2] - cur.pos[2];
  const segLenSq = sx * sx + sz * sz;
  let s = cur.s ?? (bestIdx / (n - 1)) * road.length;
  if (segLenSq > 1e-4) {
    const t = Math.max(0, Math.min(1, ((x - cur.pos[0]) * sx + (z - cur.pos[2]) * sz) / segLenSq));
    const sNext = next.s ?? (nextIdx / (n - 1)) * road.length;
    const span = sNext >= s ? sNext - s : road.length - s + sNext;
    s = (s + span * t) % road.length;
  }
  return { s, sampleIdx: bestIdx };
}

function buildMileHighSpeedway(): V3[] {
  const pts: V3[] = [];
  const rx = 148;
  const rz = 216;
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    const chicane = Math.sin(theta * 2) * 14;
    const x = Math.sin(theta) * (rx + chicane);
    const z = Math.cos(theta) * rz;
    const y = 3.2 + Math.sin(theta * 2 - 0.5) * 4.5 + Math.cos(theta) * 1.4;
    pts.push([x, y, z]);
  }
  return pts;
}

interface SpeedwayRefereeProps {
  readonly road: KolmoRoadLike;
  readonly grid: readonly GridSlotSpec[];
  readonly vehicleRefs: React.RefObject<Array<EcctrlVehicleHandle | null>>;
  readonly halfwayPos: readonly [number, number, number];
  readonly racing: boolean;
  readonly signals: SpeedwaySignals;
}

/**
 * 2027 PMNDRS frame loop: `useRef` scratch pointers read in `useFrame`, zero `useState`,
 * `@preact/signals-core` batched updates, AI spline pursuit rivals, and imperative `resetVehicle` on `[R]`.
 */
function SpeedwayReferee({ road, grid, vehicleRefs, halfwayPos, racing, signals }: SpeedwayRefereeProps) {
  const world = useWorld();
  const { world: rapierWorld } = useRapier();
  const scratch = useRef<PilotLiveTelemetry>({
    mode: "foot",
    vehicleLabel: "",
    speedKmh: 0,
    rpm: 0,
    gear: 1,
    throttle: 0,
    slip: 0,
    position: [0, 0, 0],
    quaternion: [0, 0, 0, 1],
    linearVelocity: [0, 0, 0],
  });
  const timerRef = useRef({ lapSec: 0, bestSec: Infinity, passedHalfway: false, peakKmh: 0 });
  const raceRef = useRef<{
    cars: CarRaceProgress[];
    aiCmd: VehicleInput;
    holdUntilMs: number;
    joyL: { x: number; y: number };
    quat: THREE.Quaternion;
    fwd: THREE.Vector3;
    right: THREE.Vector3;
  } | null>(null);

  if (raceRef.current === null) {
    raceRef.current = {
      cars: grid.map((slot) => ({
        s: slot.startS,
        sampleIdx: -1,
        lap: 0,
        totalProgress: slot.startS,
      })),
      aiCmd: {} as Parameters<import("@pinkaphant/ecctrl/vehicle").EcctrlVehicleHandle["setMovement"]>[0],
      holdUntilMs: 0,
      joyL: { x: 0, y: 0 },
      quat: new THREE.Quaternion(),
      fwd: new THREE.Vector3(),
      right: new THREE.Vector3(),
    };
  }

  useEffect(() => {
    const resetCar = () => {
      const actorEnt = world.queryFirst(ActorTrait);
      const piloted = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
      let targetVeh = piloted && piloted.isAlive() ? piloted : undefined;
      if (!targetVeh) {
        for (const v of world.query(VehicleTrait)) {
          if (v.get(VehicleTrait)?.id === "speedway-car") {
            targetVeh = v;
            break;
          }
        }
      }
      targetVeh = targetVeh ?? world.queryFirst(VehicleTrait);
      if (!targetVeh) return;
      const targetId = targetVeh.get(VehicleTrait)?.id ?? "speedway-car";
      const slotIdx = Math.max(
        0,
        grid.findIndex((g) => g.id === targetId),
      );
      const slot = grid[slotIdx]!;
      const actions = kolmoActions(world);
      if (racing) {
        const vehiclesById = new Map<string, ReturnType<typeof world.queryFirst>>();
        for (const v of world.query(VehicleTrait)) {
          const vid = v.get(VehicleTrait)?.id;
          if (vid) vehiclesById.set(vid, v);
        }
        for (let i = 0; i < grid.length; i++) {
          const gSlot = grid[i]!;
          const vEnt = vehiclesById.get(gSlot.id);
          if (vEnt) actions.resetVehicle(rapierWorld, vEnt, gSlot.pose);
          const c = raceRef.current?.cars[i];
          if (c) {
            c.s = gSlot.startS;
            c.sampleIdx = -1;
            c.lap = 0;
            c.totalProgress = gSlot.startS;
          }
        }
        if (raceRef.current) raceRef.current.holdUntilMs = performance.now() + 1600;
      } else {
        actions.resetVehicle(rapierWorld, targetVeh, slot.pose);
        if (raceRef.current) {
          raceRef.current.holdUntilMs = performance.now() + 1600;
          const c = raceRef.current.cars[slotIdx];
          if (c) {
            c.s = slot.startS;
            c.sampleIdx = -1;
            c.lap = 0;
            c.totalProgress = slot.startS;
          }
        }
      }
      timerRef.current.lapSec = 0;
      timerRef.current.passedHalfway = false;
      batch(() => {
        signals.pos.value = 1;
        signals.lap.value = 1;
        signals.lapTime.value = "00.0s";
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (document.documentElement.dataset.kolmoMenuOpen === "true") return;
      if (e.code !== "KeyR" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const actorEnt = world.queryFirst(ActorTrait);
      if (!actorEnt || !actorEnt.isAlive() || !actorEnt.targetFor(PilotLink)) return;
      resetCar();
    };
    const onResetEvent = () => resetCar();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("kolmo:road-reset", onResetEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("kolmo:road-reset", onResetEvent);
    };
  }, [world, rapierWorld, grid, racing, signals]);

  useFrame((_, rawDt) => {
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    const tel = readPilotTelemetry(world, scratch.current);
    const st = timerRef.current;
    const race = raceRef.current;
    if (!race) return;

    const actorEnt = world.queryFirst(ActorTrait);
    const pilotedEnt = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
    const pilotedId = pilotedEnt && pilotedEnt.isAlive() ? (pilotedEnt.get(VehicleTrait)?.id ?? "") : "";
    const roadLen = Math.max(1, road.length);

    for (let i = 0; i < grid.length; i++) {
      const slot = grid[i]!;
      const vh = vehicleRefs.current[i];
      const prog = race.cars[i]!;
      if (!vh) continue;

      const hasCurrPose =
        vh.currQuat.lengthSq() > 0.5 && (vh.currPos.x !== 0 || vh.currPos.y !== 0 || vh.currPos.z !== 0);
      const body = vh.body;
      const pos = hasCurrPose ? vh.currPos : body?.translation();
      const rot = hasCurrPose ? vh.currQuat : body?.rotation();
      if (!pos || !rot) continue;

      const proj = projectRoadArcS(road, pos.x, pos.z, prog.sampleIdx);
      prog.sampleIdx = proj.sampleIdx;
      if (prog.s > roadLen * 0.75 && proj.s < roadLen * 0.25) {
        prog.lap += 1;
      } else if (prog.s < roadLen * 0.25 && proj.s > roadLen * 0.75) {
        prog.lap -= 1;
      }
      prog.s = proj.s;
      prog.totalProgress = prog.lap * roadLen + proj.s;

      if (i > 0 && slot.id !== pilotedId) {
        if (!racing) {
          race.holdUntilMs = 0;
          race.joyL.x = 0;
          race.joyL.y = 0;
          race.aiCmd.forward = false;
          race.aiCmd.backward = false;
          race.aiCmd.steerLeft = false;
          race.aiCmd.steerRight = false;
          race.aiCmd.brake = true;
          race.aiCmd.joystickL = race.joyL;
          vh.setMovement(race.aiCmd);
          continue;
        }
        if (race.holdUntilMs === 0) race.holdUntilMs = performance.now() + 800;
        if (performance.now() < race.holdUntilMs) {
          race.joyL.x = 0;
          race.joyL.y = 0;
          race.aiCmd.forward = false;
          race.aiCmd.backward = false;
          race.aiCmd.steerLeft = false;
          race.aiCmd.steerRight = false;
          race.aiCmd.brake = true;
          race.aiCmd.joystickL = race.joyL;
          vh.setMovement(race.aiCmd);
          continue;
        }
        const lookS = (proj.s + 18) % roadLen;
        const target = road.at(lookS);
        const lx = target.left?.[0] ?? target.tangent[2];
        const lz = target.left?.[2] ?? -target.tangent[0];
        const aimWorldX = target.pos[0] + lx * slot.laneOffset;
        const aimWorldZ = target.pos[2] + lz * slot.laneOffset;
        const dx = aimWorldX - pos.x;
        const dz = aimWorldZ - pos.z;
        const len = Math.hypot(dx, dz) || 1;
        const aimX = dx / len;
        const aimZ = dz / len;

        race.quat.set(rot.x, rot.y, rot.z, rot.w);
        race.fwd.set(0, 0, 1).applyQuaternion(race.quat);
        race.right.set(-1, 0, 0).applyQuaternion(race.quat);

        const steerErr = race.right.x * aimX + race.right.z * aimZ;
        const steerX = Math.max(-1, Math.min(1, steerErr * 2.4));

        const tNear = road.at((proj.s + 8) % roadLen).tangent;
        const tFar = road.at((proj.s + 28) % roadLen).tangent;
        const curveDot = tNear[0] * tFar[0] + tNear[2] * tFar[2];
        const alignDot = race.fwd.x * aimX + race.fwd.z * aimZ;
        const lv = vh.currLinVel.lengthSq() > 1e-4 ? vh.currLinVel : body?.linvel();
        const speedMs = lv ? Math.hypot(lv.x, lv.z) : 0;
        const pace = i === 1 ? 0.96 : i === 2 ? 0.92 : 0.88;
        const slowCorner = (curveDot < 0.90 && speedMs > 20) || (alignDot < 0.84 && speedMs > 16);

        race.joyL.x = steerX;
        race.joyL.y = slowCorner ? 0.28 : pace;
        race.aiCmd.forward = !slowCorner;
        race.aiCmd.backward = false;
        race.aiCmd.steerLeft = steerX < -0.10;
        race.aiCmd.steerRight = steerX > 0.10;
        race.aiCmd.brake = slowCorner && speedMs > 25;
        race.aiCmd.joystickL = race.joyL;
        vh.setMovement(race.aiCmd);
      }
    }

    let focusIdx = 0;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i]!.id === pilotedId) {
        focusIdx = i;
        break;
      }
    }
    const focusProgress = race.cars[focusIdx]!.totalProgress;
    let standing = 1;
    for (let i = 0; i < grid.length; i++) {
      if (i !== focusIdx && race.cars[i]!.totalProgress > focusProgress) {
        standing += 1;
      }
    }

    if (tel.mode !== "foot") {
      st.lapSec += dt;
      if (tel.speedKmh > st.peakKmh) st.peakKmh = tel.speedKmh;
    }

    const dxHalf = tel.position[0] - halfwayPos[0];
    const dzHalf = tel.position[2] - halfwayPos[2];
    if (!st.passedHalfway && dxHalf * dxHalf + dzHalf * dzHalf < 28 * 28) {
      st.passedHalfway = true;
    }

    const startPos = grid[focusIdx]!.pose.position;
    const dxStart = tel.position[0] - startPos[0];
    const dzStart = tel.position[2] - startPos[2];
    if (st.passedHalfway && st.lapSec > 5 && dxStart * dxStart + dzStart * dzStart < 22 * 22) {
      if (st.lapSec < st.bestSec) st.bestSec = st.lapSec;
      st.lapSec = 0;
      st.passedHalfway = false;
      signals.lap.value += 1;
    }

    const nextTime = `${st.lapSec.toFixed(1).padStart(4, "0")}s`;
    if (signals.pos.value !== standing || signals.lapTime.value !== nextTime) {
      batch(() => {
        signals.pos.value = standing;
        signals.lapTime.value = nextTime;
      });
    }
  });

  return null;
}

function SpeedwayTimingStrip({
  racing,
  onToggleRacing,
  signals,
}: {
  readonly racing: boolean;
  readonly onToggleRacing: () => void;
  readonly signals: SpeedwaySignals;
}) {
  const lineRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!racing) return;
    return effect(() => {
      if (!lineRef.current) return;
      lineRef.current.textContent =
        `P${signals.pos.value}/4 · L${signals.lap.value} · ${signals.lapTime.value}`;
    });
  }, [racing, signals]);

  if (!racing) {
    return (
      <button
        type="button"
        data-kolmo-hud="true"
        onClick={(e) => {
          if (e.detail !== 0) e.currentTarget.blur();
          onToggleRacing();
        }}
        style={{
          position: "fixed",
          top: "calc(max(10px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 48px))",
          right: "max(10px, env(safe-area-inset-right))",
          zIndex: 110,
          minHeight: 30,
          padding: "0 11px",
          border: "1px solid rgba(255, 255, 255, 0.20)",
          borderRadius: 8,
          background: "rgba(11, 15, 23, 0.48)",
          color: "#fcd34d",
          font: "650 11px/1 system-ui, -apple-system, sans-serif",
          cursor: "pointer",
          boxShadow: "0 2px 10px rgba(0, 0, 0, 0.22)",
        }}
      >
        Race ▸
      </button>
    );
  }

  return (
    <div
      data-kolmo-hud="true"
      style={{
        position: "fixed",
        top: "calc(max(10px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 48px))",
        right: "max(10px, env(safe-area-inset-right))",
        maxWidth: "calc(100vw - 124px)",
        zIndex: 110,
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 8px",
        background: "rgba(11, 15, 23, 0.56)",
        border: "1px solid rgba(255, 255, 255, 0.18)",
        borderRadius: 8,
        color: "#e2e8f0",
        font: "600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace",
        fontVariantNumeric: "tabular-nums",
        overflow: "hidden",
      }}
    >
      <span ref={lineRef} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} />
      <button
        type="button"
        onClick={(e) => {
          if (e.detail !== 0) e.currentTarget.blur();
          window.dispatchEvent(new CustomEvent("kolmo:road-reset"));
        }}
        style={{
          minHeight: 26,
          padding: "2px 8px",
          border: "1px solid rgba(255, 255, 255, 0.22)",
          borderRadius: 6,
          background: "rgba(30, 41, 59, 0.65)",
          color: "#f8fafc",
          font: "600 10.5px/1.2 ui-monospace, monospace",
          cursor: "pointer",
          flexShrink: 0,
        }}
      >
        Reset
      </button>
      <button
        type="button"
        onClick={(e) => {
          if (e.detail !== 0) e.currentTarget.blur();
          onToggleRacing();
        }}
        style={{
          minHeight: 26,
          padding: "2px 8px",
          border: "1px solid rgba(248, 113, 113, 0.45)",
          borderRadius: 6,
          background: "transparent",
          color: "#fca5a5",
          font: "650 10.5px/1.2 system-ui, -apple-system, sans-serif",
          cursor: "pointer",
          flexShrink: 0,
        }}
      >
        Stop
      </button>
    </div>
  );
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const [racing, setRacing] = useState(false);
  const signals = useMemo<SpeedwaySignals>(
    () => ({
      pos: signal(1),
      lap: signal(1),
      lapTime: signal("00.0s"),
    }),
    [],
  );
  const starterCar = useKolmogorovRecipeBundle("group-b-rally");
  const rivalCar1 = useKolmogorovRecipeBundle("drift-coupe");
  const rivalCar2 = useKolmogorovRecipeBundle(RIVAL2_RECIPE);
  const rivalCar3 = useKolmogorovRecipeBundle("baja-trophy");
  const vehicleRefs = useRef<Array<EcctrlVehicleHandle | null>>([null, null, null, null]);

  const world = useMemo(() => {
    const builtRoad = roadFromPoints(buildMileHighSpeedway(), 6.5, 2.0);
    const settlement = planSettlement(builtRoad, "town", 42, { centerS: 120, setback: 3 });
    const c12Batches = instanceBatches(settlement.pieces);
    const shoulder = settlementShoulderWidth("town", 3);
    const land = makeTerrain(42, builtRoad, {
      amplitude: 14,
      noise: { wavelength: 160, octaves: 4, gain: 0.5, lacunarity: 2 },
      maxSlope: 0.52,
      minShoulder: shoulder,
      verge: 5,
    });
    const graded = heightWithHousePads(
      (x, z) => land.height(x, z),
      housePadsFromBuildings(settlement.buildings),
      { maxSlope: 0.52, road: builtRoad },
    );
    const hf = sampleRapierHeightfield({ ...land, height: graded }, [-288, 0, -288], 576, 160);
    const s0 = builtRoad.at(56);
    const sHalf = builtRoad.at(builtRoad.length * 0.5);
    const lx = s0.left?.[0] ?? 1;
    const lz = s0.left?.[2] ?? 0;

    const chicaneCrates = [60, 140, 240, 340, 440, 540].map((s, idx) => {
      const sample = builtRoad.at(s % builtRoad.length);
      const side = idx % 2 === 0 ? 1 : -1;
      const sx = sample.left?.[0] ?? 1;
      const sz = sample.left?.[2] ?? 0;
      const bx = sample.pos[0] + sx * side * 9.5;
      const bz = sample.pos[2] + sz * side * 9.5;
      return {
        id: `chicane-${idx}`,
        position: [
          bx,
          graded(bx, bz) + 0.88,
          bz,
        ] as [number, number, number],
        seed: 101 + idx * 17,
      };
    });

    const radarSpec = {
      range: 144,
      headingUp: true,
      roads: [radarRoadFromSpline(builtRoad, { id: "mile-high-speedway", maxStep: 8 })],
      footprints: radarFootprintsFromBatches(c12Batches),
    };

    return {
      road: builtRoad,
      heights: hf,
      batches: c12Batches,
      buildings: settlement.buildings,
      radarSpec,
      halfwayPos: [sHalf.pos[0], sHalf.pos[1], sHalf.pos[2]] as [number, number, number],
      chicaneCrates,
      actorPos: [
        s0.pos[0] - lx * 3.8,
        s0.pos[1] + ACTOR_GROUND_CLEARANCE,
        s0.pos[2] - lz * 3.8,
      ] as [number, number, number],
    };
  }, []);

  const grid = useMemo<GridSlotSpec[]>(() => {
    const road = world.road;
    return [
      {
        id: "speedway-car",
        label: "Group B Rally",
        startS: 68,
        laneOffset: -2.4,
        pose: computeSplineSpawnPose(road, 68, -2.4, computeBundleLowestTireY(starterCar), 0.14),
      },
      {
        id: "rival-1",
        label: "86 Touge Coupe",
        startS: 80,
        laneOffset: 2.4,
        pose: computeSplineSpawnPose(road, 80, 2.4, computeBundleLowestTireY(rivalCar1), 0.14),
      },
      {
        id: "rival-2",
        label: "4-Door Sedan",
        startS: 94,
        laneOffset: -2.4,
        pose: computeSplineSpawnPose(road, 94, -2.4, computeBundleLowestTireY(rivalCar2), 0.14),
      },
      {
        id: "rival-3",
        label: "Baja Trophy Pickup",
        startS: 108,
        laneOffset: 2.4,
        pose: computeSplineSpawnPose(road, 108, 2.4, computeBundleLowestTireY(rivalCar3), 0.14),
      },
    ];
  }, [world.road, starterCar, rivalCar1, rivalCar2, rivalCar3]);

  const bundles = [starterCar, rivalCar1, rivalCar2, rivalCar3] as const;

  return (
    <>
      <Game skybox="day" dropSpawn disabledKeys={{ flip: true }}>
        <Terrain heights={world.heights} segments={160} size={[576, 576]} color="#4d5c3b" road={world.road} />
        <RoadRibbon road={world.road} />
        <Settlement batches={world.batches} buildings={world.buildings} />
        <Actor ref={actorRef} position={world.actorPos} view="tps" />
        {grid.map((slot, idx) => (
          <Vehicle
            key={slot.id}
            id={slot.id}
            label={slot.label}
            bundle={bundles[idx]!}
            position={slot.pose.position}
            quaternion={slot.pose.quaternion}
            headlights={idx === 0}
            defaultPiloted={idx === 0}
            vehicleRef={(h) => {
              vehicleRefs.current[idx] = h;
            }}
          />
        ))}
        {world.chicaneCrates.map((crate) => (
          <BreakableJunk
            key={crate.id}
            id={crate.id}
            position={crate.position}
            radiusM={0.85}
            color="#a8a29e"
            seed={crate.seed}
          />
        ))}
        <SpeedwayReferee
          road={world.road}
          grid={grid}
          vehicleRefs={vehicleRefs}
          halfwayPos={world.halfwayPos}
          racing={racing}
          signals={signals}
        />
        <Firearm />
        <Toolgun actorRef={actorRef} />
        <Hud />
      </Game>
      <SpeedwayTimingStrip racing={racing} onToggleRacing={() => setRacing((r) => !r)} signals={signals} />
      <Radar spec={world.radarSpec} />
    </>
  );
}
