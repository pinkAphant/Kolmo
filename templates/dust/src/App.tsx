import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { effect, signal } from "@preact/signals-core";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  ActorTrait,
  BreakableJunk,
  C12SinglePiece,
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
  Water,
  computeBundleLowestTireY,
  computeSurfaceSpawnPose,
  kolmoActions,
  radarFootprintsFromBatches,
  radarRoadFromSpline,
  readPilotTelemetry,
  sampleRapierHeightfieldFromFn,
  settlementShoulderWidth,
  heightWithHousePads,
  housePadsFromBuildings,
  useKolmogorovRecipeBundle,
  useWorld,
  type EcctrlHandle,
  type PilotLiveTelemetry,
  type SurfaceSpawnPose,
} from "@pinkaphant/kolmo";
import { instanceBatches, planSettlement } from "@khr3/c12";
import { frontage, roadFromPoints, type V3 } from "@khr3/roads";

const TOTAL_SALVAGE = 6;
const salvageSignal = signal(0);
const peakSpeedSignal = signal("0 km/h");

interface SalvageTargetSpec {
  readonly id: string;
  readonly position: [number, number, number];
  readonly radiusM: number;
  readonly massKg: number;
  readonly color: string;
  readonly seed: number;
  readonly buoyant: boolean;
}

function IslandSalvageDirector({ carPose }: { readonly carPose: SurfaceSpawnPose }) {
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
  const peakRef = useRef(0);

  useEffect(() => {
    const resetToSpur = () => {
      const actorEnt = world.queryFirst(ActorTrait);
      const piloted = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
      let targetVeh = piloted && piloted.isAlive() ? piloted : undefined;
      if (!targetVeh) {
        for (const v of world.query(VehicleTrait)) {
          if (v.get(VehicleTrait)?.id === "scrap") {
            targetVeh = v;
            break;
          }
        }
      }
      targetVeh = targetVeh ?? world.queryFirst(VehicleTrait);
      if (!targetVeh) return;
      kolmoActions(world).resetVehicle(rapierWorld, targetVeh, carPose);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyR" || e.repeat) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      resetToSpur();
    };
    const onResetEvent = () => resetToSpur();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("kolmo:dust-reset", onResetEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("kolmo:dust-reset", onResetEvent);
    };
  }, [world, rapierWorld, carPose]);

  useFrame(() => {
    const tel = readPilotTelemetry(world, scratch.current);
    if (tel.mode !== "foot" && tel.speedKmh > peakRef.current) {
      peakRef.current = tel.speedKmh;
      const nextPeak = `${Math.round(peakRef.current)} km/h`;
      if (peakSpeedSignal.value !== nextPeak) {
        peakSpeedSignal.value = nextPeak;
      }
    }
  });

  return null;
}

function IslandSalvageHud() {
  const [hidden, setHidden] = useState(false);
  const lineRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    return effect(() => {
      const el = lineRef.current;
      if (!el) return;
      const count = Math.min(TOTAL_SALVAGE, salvageSignal.value);
      const cleared = count >= TOTAL_SALVAGE ? " · CLEARED" : "";
      el.textContent = `SALVAGE ${count}/${TOTAL_SALVAGE}${cleared} · ${peakSpeedSignal.value}`;
    });
  }, [hidden]);

  return (
    <div
      style={{
        position: "fixed",
        top: "max(12px, env(safe-area-inset-top))",
        left: "50%",
        transform: "translateX(-50%)",
        maxWidth: "calc(100vw - 140px)",
        zIndex: 110,
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 8px",
        borderRadius: 4,
        border: "1px solid oklch(27% 0.010 265)",
        background: "oklch(16.5% 0.008 265 / 0.9)",
        color: "oklch(94% 0.008 85)",
        font: '600 11px/1.3 "IBM Plex Mono", ui-monospace, monospace',
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
      }}
    >
      {hidden ? null : (
        <>
          <span ref={lineRef} style={{ color: "oklch(80% 0.165 78)", overflow: "hidden", textOverflow: "ellipsis" }}>
            {`SALVAGE 0/${TOTAL_SALVAGE} · 0 km/h`}
          </span>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("kolmo:dust-reset"))}
            style={{
              minHeight: 24,
              padding: "2px 7px",
              borderRadius: 2,
              border: "1px solid oklch(27% 0.010 265)",
              background: "oklch(21% 0.009 265)",
              color: "oklch(94% 0.008 85)",
              font: '600 10px/1.2 "IBM Plex Mono", ui-monospace, monospace',
              cursor: "pointer",
            }}
          >
            RESET
          </button>
        </>
      )}
      <button
        type="button"
        onClick={() => setHidden((h) => !h)}
        style={{
          minHeight: 24,
          padding: "2px 6px",
          borderRadius: 2,
          border: "1px solid oklch(27% 0.010 265)",
          background: "transparent",
          color: "#94a3b8",
          font: '700 10px/1.2 "IBM Plex Mono", ui-monospace, monospace',
          cursor: "pointer",
        }}
      >
        {hidden ? "SALVAGE ▾" : "✕"}
      </button>
    </div>
  );
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const scrapCarBundle = useKolmogorovRecipeBundle("baja-trophy");
  const scrapLowestTireY = useMemo(() => computeBundleLowestTireY(scrapCarBundle), [scrapCarBundle]);

  const world = useMemo(() => {
    const spurPoints: V3[] = [
      [-64, 5.2, -32],
      [-28, 7.6, -12],
      [6, 9.2, 8],
      [42, 6.4, 24],
      [74, 2.2, 38],
    ];
    const road = roadFromPoints(spurPoints, 4.0, 2.0);
    const settlement = planSettlement(road, "village", 11, { centerS: 72, setback: 2 });
    const batches = instanceBatches(settlement.pieces);
    const flatRadius = road.halfWidth + 2 + settlementShoulderWidth("village", 2);

    const islandHeight = (x: number, z: number): number => {
      const r = Math.hypot(x, z);
      const ridge =
        12.5 -
        r * 0.105 +
        1.8 * Math.sin(x * 0.042) * Math.cos(z * 0.038) +
        0.75 * Math.cos((x + z) * 0.06);
      const raw = Math.max(-5.5, ridge);

      let bestDist = Infinity;
      let roadY = 0;
      const samples = road.samples;
      for (let i = 0; i < samples.length - 1; i++) {
        const a = samples[i]!;
        const b = samples[i + 1]!;
        const ax = b.pos[0] - a.pos[0];
        const az = b.pos[2] - a.pos[2];
        const lenSq = ax * ax + az * az || 1;
        const t = Math.max(0, Math.min(1, ((x - a.pos[0]) * ax + (z - a.pos[2]) * az) / lenSq));
        const px = a.pos[0] + ax * t;
        const pz = a.pos[2] + az * t;
        const d = Math.hypot(x - px, z - pz);
        if (d < bestDist) {
          bestDist = d;
          roadY = a.pos[1] + (b.pos[1] - a.pos[1]) * t;
        }
      }

      if (bestDist <= road.halfWidth + 2.5) return roadY;
      if (bestDist < flatRadius) {
        const u = (bestDist - (road.halfWidth + 2.5)) / Math.max(1, flatRadius - (road.halfWidth + 2.5));
        const s = u * u * (3 - 2 * u);
        return roadY + (raw - roadY) * s;
      }
      return raw;
    };

    const ground = heightWithHousePads(islandHeight, housePadsFromBuildings(settlement.buildings), { maxSlope: 0.5, road });
    const heights = sampleRapierHeightfieldFromFn(ground, -192, -192, 384, 384, 128);
    const carPose = computeSurfaceSpawnPose(ground, 12, 6, 0.55, scrapLowestTireY, 0.03);
    const actor: [number, number, number] = [6, ground(6, 10) + ACTOR_GROUND_CLEARANCE, 10];
    const lots = frontage(road, { spacing: 24, setback: 6 });
    const depotLot = lots[0];
    const canopy: [number, number, number] = depotLot
      ? [depotLot.front[0], depotLot.groundY, depotLot.front[2]]
      : [-24, ground(-24, -6), -6];
    const pump: [number, number, number] = depotLot
      ? [depotLot.front[0] + depotLot.facing[0] * 2.2, depotLot.groundY, depotLot.front[2] + depotLot.facing[2] * 2.2]
      : [-21, ground(-21, -6), -6];

    const salvageTargets: SalvageTargetSpec[] = [
      { id: "salvage-surf-a", position: [84, 0.4, 44], radiusM: 0.85, massKg: 45, color: "#b45309", seed: 17, buoyant: true },
      { id: "salvage-surf-b", position: [94, 0.4, 30], radiusM: 0.95, massKg: 55, color: "#0f766e", seed: 29, buoyant: true },
      { id: "salvage-cove-c", position: [70, 0.4, -76], radiusM: 0.90, massKg: 50, color: "#c2410c", seed: 41, buoyant: true },
      { id: "salvage-spur-d", position: [-44, ground(-44, -22) + 0.9, -22], radiusM: 0.85, massKg: 40, color: "#d97706", seed: 53, buoyant: false },
      { id: "salvage-trail-e", position: [36, ground(36, -16) + 0.88, -16], radiusM: 0.88, massKg: 48, color: "#0284c7", seed: 67, buoyant: false },
      { id: "salvage-ridge-f", position: [-10, ground(-10, 30) + 0.95, 30], radiusM: 0.92, massKg: 52, color: "#eab308", seed: 83, buoyant: false },
    ];

    const radarSpec = {
      range: 120,
      headingUp: true,
      roads: [radarRoadFromSpline(road, { id: "coastal-spur", maxStep: 6 })],
      footprints: radarFootprintsFromBatches(batches),
    };

    return {
      road,
      batches,
      heights,
      actor,
      carPose,
      canopy,
      pump,
      salvageTargets,
      radarSpec,
    };
  }, [scrapLowestTireY]);

  return (
    <>
      <Game skybox="day" dropSpawn disabledKeys={{ flip: true }}>
        <Terrain heights={world.heights} segments={128} size={[384, 384]} color="#59503f" />
        <Water size={[576, 576]} segments={96} seed={11} wavelength={20} amplitude={0.38} steepness={0.75} />
        <RoadRibbon road={world.road} />
        <Settlement batches={world.batches} />
        <Actor ref={actorRef} position={world.actor} />
        <Vehicle
          id="scrap"
          label="Baja Trophy 4x4"
          bundle={scrapCarBundle}
          defaultPiloted
          buoyant
          position={world.carPose.position}
          quaternion={world.carPose.quaternion}
        />
        <C12SinglePiece kind="FoundationSquare" position={world.canopy} yawStep={0} />
        <C12SinglePiece kind="Roof" position={[world.canopy[0], world.canopy[1] + 3.0, world.canopy[2]]} yawStep={0} />
        <C12SinglePiece kind="Wall" position={world.pump} yawStep={3} />
        {world.salvageTargets.map((item) => (
          <BreakableJunk
            key={item.id}
            id={item.id}
            position={item.position}
            radiusM={item.radiusM}
            massKg={item.massKg}
            color={item.color}
            seed={item.seed}
            buoyant={item.buoyant}
            onBreak={() => {
              salvageSignal.value += 1;
            }}
          />
        ))}
        <IslandSalvageDirector carPose={world.carPose} />
        <Firearm />
        <Toolgun actorRef={actorRef} />
        <Hud />
      </Game>
      <IslandSalvageHud />
      <Radar spec={world.radarSpec} />
    </>
  );
}
