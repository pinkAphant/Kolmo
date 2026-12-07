import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { batch, effect, signal } from "@preact/signals-core";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  BreakableJunk,
  Game,
  Hud,
  Radar,
  RoadRibbon,
  Settlement,
  Terrain,
  Toolgun,
  Vehicle,
  VehicleTrait,
  computeSplineSpawnPose,
  kolmoActions,
  radarFootprintsFromBatches,
  radarRoadFromSpline,
  readPilotTelemetry,
  settlementShoulderWidth,
  useKolmogorovCarBundle,
  useWorld,
  type EcctrlHandle,
  type PilotLiveTelemetry,
} from "@pinkaphant/kolmo";
import { instanceBatches, planSettlement } from "@khr3/c12";
import { makeTerrain, roadFromPoints, sampleRapierHeightfield, type V3 } from "@khr3/roads";

const lapSignal = signal(1);
const lapTimeSignal = signal("00.0s");
const bestLapSignal = signal("--.-s");
const peakKmhSignal = signal("0 km/h");
const smashedSignal = signal(0);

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
  readonly startPos: readonly [number, number, number];
  readonly startQuat: readonly [number, number, number, number];
  readonly halfwayPos: readonly [number, number, number];
}

/**
 * 2027 PMNDRS frame loop: `useRef` scratch pointers read in `useFrame`, zero `useState`,
 * `@preact/signals-core` batched updates, and imperative `resetVehicle` on `[R]`.
 */
function SpeedwayReferee({ startPos, startQuat, halfwayPos }: SpeedwayRefereeProps) {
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyR" || e.repeat) return;
      const veh = world.queryFirst(VehicleTrait);
      if (!veh) return;
      kolmoActions(world).resetVehicle(rapierWorld, veh, { position: startPos, quaternion: startQuat });
      timerRef.current.lapSec = 0;
      timerRef.current.passedHalfway = false;
      batch(() => {
        lapTimeSignal.value = "00.0s";
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [world, rapierWorld, startPos, startQuat]);

  useFrame((_, rawDt) => {
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    const tel = readPilotTelemetry(world, scratch.current);
    const st = timerRef.current;

    if (tel.mode !== "foot") {
      st.lapSec += dt;
      if (tel.speedKmh > st.peakKmh) st.peakKmh = tel.speedKmh;
    }

    const dxHalf = tel.position[0] - halfwayPos[0];
    const dzHalf = tel.position[2] - halfwayPos[2];
    if (!st.passedHalfway && dxHalf * dxHalf + dzHalf * dzHalf < 28 * 28) {
      st.passedHalfway = true;
    }

    const dxStart = tel.position[0] - startPos[0];
    const dzStart = tel.position[2] - startPos[2];
    if (st.passedHalfway && st.lapSec > 5 && dxStart * dxStart + dzStart * dzStart < 22 * 22) {
      if (st.lapSec < st.bestSec) st.bestSec = st.lapSec;
      const finishedBest = `${st.bestSec.toFixed(1)}s`;
      st.lapSec = 0;
      st.passedHalfway = false;
      batch(() => {
        lapSignal.value += 1;
        bestLapSignal.value = finishedBest;
      });
    }

    const nextTime = `${st.lapSec.toFixed(1).padStart(4, "0")}s`;
    const nextPeak = `${Math.round(st.peakKmh)} km/h`;
    if (lapTimeSignal.value !== nextTime || peakKmhSignal.value !== nextPeak) {
      batch(() => {
        lapTimeSignal.value = nextTime;
        peakKmhSignal.value = nextPeak;
      });
    }
  });

  return null;
}

function SpeedwayTimingStrip() {
  const lineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    return effect(() => {
      if (!lineRef.current) return;
      lineRef.current.textContent =
        `LAP ${lapSignal.value} · ${lapTimeSignal.value} · BEST ${bestLapSignal.value} · PEAK ${peakKmhSignal.value} · SMASH ${smashedSignal.value} · [R] RESET`;
    });
  }, []);

  return (
    <div
      ref={lineRef}
      style={{
        position: "fixed",
        top: "max(12px, env(safe-area-inset-top))",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 110,
        padding: "5px 10px",
        background: "rgba(9, 11, 15, 0.84)",
        border: "1px solid rgba(148, 163, 184, 0.28)",
        color: "#e2e8f0",
        font: "600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace",
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
        pointerEvents: "none",
      }}
    />
  );
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const starterCar = useKolmogorovCarBundle(0xbfa4d5ac);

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
    const hf = sampleRapierHeightfield(land, [-288, 0, -288], 576, 160);
    const spawnPose = computeSplineSpawnPose(builtRoad, 24, 0, -0.64, 0.04);
    const s0 = builtRoad.at(24);
    const sHalf = builtRoad.at(builtRoad.length * 0.5);
    const lx = s0.left?.[0] ?? 1;
    const lz = s0.left?.[2] ?? 0;

    const chicaneCrates = [60, 140, 240, 340, 440, 540].map((s, idx) => {
      const sample = builtRoad.at(s % builtRoad.length);
      const side = idx % 2 === 0 ? 1 : -1;
      const sx = sample.left?.[0] ?? 1;
      const sz = sample.left?.[2] ?? 0;
      return {
        id: `chicane-${idx}`,
        position: [
          sample.pos[0] + sx * side * 3.8,
          sample.pos[1] + 0.9,
          sample.pos[2] + sz * side * 3.8,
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
      radarSpec,
      spawnPose,
      halfwayPos: [sHalf.pos[0], sHalf.pos[1], sHalf.pos[2]] as [number, number, number],
      chicaneCrates,
      actorPos: [
        s0.pos[0] + lx * 4.0,
        s0.pos[1] + ACTOR_GROUND_CLEARANCE,
        s0.pos[2] + lz * 4.0,
      ] as [number, number, number],
    };
  }, []);

  return (
    <>
      <Game skybox="day" dropSpawn disabledKeys={{ flip: true }}>
        <Terrain heights={world.heights} segments={160} size={[576, 576]} color="#4d5c3b" />
        <RoadRibbon road={world.road} />
        <Settlement batches={world.batches} />
        <Actor ref={actorRef} position={world.actorPos} view="tps" />
        <Vehicle
          id="speedway-car"
          label="KHR-0xBFA4D5AC"
          bundle={starterCar}
          defaultPiloted
          position={world.spawnPose.position}
          quaternion={world.spawnPose.quaternion}
          headlights
        />
        {world.chicaneCrates.map((crate) => (
          <BreakableJunk
            key={crate.id}
            id={crate.id}
            position={crate.position}
            radiusM={0.85}
            massKg={36}
            color="#d97706"
            seed={crate.seed}
            onBreak={() => {
              smashedSignal.value += 1;
            }}
          />
        ))}
        <SpeedwayReferee
          startPos={world.spawnPose.position}
          startQuat={world.spawnPose.quaternion}
          halfwayPos={world.halfwayPos}
        />
        <Toolgun actorRef={actorRef} />
        <Hud actorId="pilot" />
      </Game>
      <SpeedwayTimingStrip />
      <Radar spec={world.radarSpec} />
    </>
  );
}
