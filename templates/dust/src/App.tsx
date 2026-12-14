import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { effect, signal, type Signal } from "@preact/signals-core";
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

interface IslandSignals {
  readonly salvage: Signal<number>;
  readonly peakSpeed: Signal<string>;
}

interface SalvageTargetSpec {
  readonly id: string;
  readonly position: [number, number, number];
  readonly radiusM: number;
  readonly color: string;
  readonly seed: number;
  readonly buoyant: boolean;
}

function IslandSalvageDirector({
  carPose,
  signals,
}: {
  readonly carPose: SurfaceSpawnPose;
  readonly signals: IslandSignals;
}) {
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
      if (document.documentElement.dataset.kolmoMenuOpen === "true") return;
      if (e.code !== "KeyR" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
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
      if (signals.peakSpeed.value !== nextPeak) {
        signals.peakSpeed.value = nextPeak;
      }
    }
  });

  return null;
}

function IslandSalvageHud({ signals }: { readonly signals: IslandSignals }) {
  const [hidden, setHidden] = useState(false);
  const lineRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    return effect(() => {
      const el = lineRef.current;
      if (!el) return;
      const count = Math.min(TOTAL_SALVAGE, signals.salvage.value);
      const cleared = count >= TOTAL_SALVAGE ? " · Cleared" : "";
      el.textContent = `Salvage ${count}/${TOTAL_SALVAGE}${cleared} · ${signals.peakSpeed.value}`;
    });
  }, [signals]);

  return (
    <div
      data-kolmo-hud="true"
      style={{
        position: "fixed",
        top: "calc(max(10px, env(safe-area-inset-top)) + 48px)",
        right: "max(10px, env(safe-area-inset-right))",
        maxWidth: "calc(100vw - 124px)",
        zIndex: 110,
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 8px",
        borderRadius: 6,
        border: "1px solid oklch(27% 0.010 265)",
        background: "oklch(16.5% 0.008 265 / 0.9)",
        color: "oklch(94% 0.008 85)",
        font: "600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace",
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
      }}
    >
      <span
        ref={lineRef}
        style={{
          display: hidden ? "none" : undefined,
          color: "oklch(80% 0.165 78)",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {`Salvage 0/${TOTAL_SALVAGE} · 0 km/h`}
      </span>
      <button
        type="button"
        onClick={(e) => {
          if (e.detail !== 0) e.currentTarget.blur();
          window.dispatchEvent(new CustomEvent("kolmo:dust-reset"));
        }}
        style={{
          display: hidden ? "none" : undefined,
          minHeight: 24,
          padding: "2px 8px",
          borderRadius: 4,
          border: "1px solid oklch(27% 0.010 265)",
          background: "oklch(21% 0.009 265)",
          color: "oklch(94% 0.008 85)",
          font: "600 10.5px/1.2 ui-monospace, monospace",
          cursor: "pointer",
        }}
      >
        Reset
      </button>
      <button
        type="button"
        onClick={(e) => {
          if (e.detail !== 0) e.currentTarget.blur();
          setHidden((h) => !h);
        }}
        style={{
          minHeight: 24,
          padding: "2px 6px",
          borderRadius: 4,
          border: "1px solid oklch(27% 0.010 265)",
          background: "transparent",
          color: "#94a3b8",
          font: "700 10.5px/1.2 ui-monospace, monospace",
          cursor: "pointer",
        }}
      >
        {hidden ? "Salvage ▾" : "✕"}
      </button>
    </div>
  );
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const signals = useMemo<IslandSignals>(
    () => ({
      salvage: signal(0),
      peakSpeed: signal("0 km/h"),
    }),
    [],
  );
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
    const pump: [number, number, number] = depotLot
      ? [depotLot.front[0] + depotLot.facing[0] * 2.2, depotLot.groundY, depotLot.front[2] + depotLot.facing[2] * 2.2]
      : [-21, ground(-21, -6), -6];

    const salvageTargets: SalvageTargetSpec[] = [
      { id: "salvage-surf-a", position: [84, 0.25, 44], radiusM: 0.85, color: "#b45309", seed: 17, buoyant: true },
      { id: "salvage-surf-b", position: [94, 0.25, 30], radiusM: 0.95, color: "#0f766e", seed: 29, buoyant: true },
      { id: "salvage-cove-c", position: [70, 0.25, -76], radiusM: 0.90, color: "#c2410c", seed: 41, buoyant: true },
      { id: "salvage-spur-d", position: [-44, ground(-44, -22) + 0.72, -22], radiusM: 0.85, color: "#9a8c7a", seed: 53, buoyant: false },
      { id: "salvage-trail-e", position: [36, ground(36, -16) + 0.75, -16], radiusM: 0.88, color: "#64748b", seed: 67, buoyant: false },
      { id: "salvage-ridge-f", position: [-10, ground(-10, 30) + 0.78, 30], radiusM: 0.92, color: "#a8a29e", seed: 83, buoyant: false },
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
      buildings: settlement.buildings,
      heights,
      actor,
      carPose,
      pump,
      salvageTargets,
      radarSpec,
    };
  }, [scrapLowestTireY]);

  return (
    <>
      <Game skybox="day" dropSpawn disabledKeys={{ flip: true }}>
        <Terrain heights={world.heights} segments={128} size={[384, 384]} color="#59503f" road={world.road} />
        <Water size={[576, 576]} segments={96} seed={11} wavelength={20} amplitude={0.38} steepness={0.75} />
        <RoadRibbon road={world.road} />
        <Settlement batches={world.batches} buildings={world.buildings} skinTheme="marine" />
        <Actor ref={actorRef} position={world.actor} view="tps" />
        <Vehicle
          id="scrap"
          label="Baja Trophy 4x4"
          bundle={scrapCarBundle}
          defaultPiloted
          buoyant
          position={world.carPose.position}
          quaternion={world.carPose.quaternion}
        />
        <BreakableJunk position={world.pump} radiusM={0.55} color="#c2410c" seed={97} />
        {world.salvageTargets.map((item) => (
          <BreakableJunk
            key={item.id}
            id={item.id}
            position={item.position}
            radiusM={item.radiusM}
            color={item.color}
            seed={item.seed}
            buoyant={item.buoyant}
            onBreak={() => {
              signals.salvage.value += 1;
            }}
          />
        ))}
        <IslandSalvageDirector carPose={world.carPose} signals={signals} />
        <Firearm />
        <Toolgun actorRef={actorRef} />
        <Hud />
      </Game>
      <IslandSalvageHud signals={signals} />
      <Radar spec={world.radarSpec} />
    </>
  );
}
