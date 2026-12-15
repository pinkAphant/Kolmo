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
  SeededLandscape,
  WorldProvider,
  WorldStreamTrait,
  kolmoWorld,
  Firearm,
  Toolgun,
  Vehicle,
  VehicleTrait,
  Water,
  computeBundleLowestTireY,
  computeSplineSpawnPose,
  kolmoActions,
  radarFootprintsFromBatches,
  radarRoadFromSpline,
  readPilotTelemetry,
  useKolmogorovRecipeBundle,
  useWorld,
  type EcctrlHandle,
  type PilotLiveTelemetry,
  type SurfaceSpawnPose,
} from "@pinkaphant/kolmo";
import {
  compileSeededWorld,
  createWorldEdits,
  type SeededWorldOptions,
  type WorldChanges,
  type SeededWorld,
} from "@pinkaphant/kolmo/world";
import { useTrait } from "koota/react";
import type { V3 } from "@khr3/roads";

const DEFAULT_WORLD = { seed: 11 } as const;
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
        top: "calc(max(10px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 0px) + var(--kolmo-right-utility-height, 0px))",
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

function IslandRadar({ plan }: { plan: Extract<SeededWorld, { coastal: true }> }) {
  const stream = useTrait(kolmoWorld, WorldStreamTrait);
  const sector = stream?.sector ?? 0;
  const lane = stream?.lane ?? 0;
  const spec = useMemo(() => {
    const tiles = stream?.mainland ? plan.windowAt(sector, lane) : [];
    return {
      range: 160,
      headingUp: true,
      roads: [
        radarRoadFromSpline(plan.ring, { id: "ring" }),
        radarRoadFromSpline(plan.bridge, { id: "bridge" }),
        ...tiles.flatMap(t => t.road ? [radarRoadFromSpline(t.road, {id:t.id})] : []),
      ],
      footprints: [...plan.ports, ...tiles.flatMap(t => t.settlement ? [t.settlement] : [])]
        .flatMap(p => radarFootprintsFromBatches(p.batches)),
    };
  }, [plan, sector, lane, stream?.mainland]);
  return <Radar spec={spec} />;
}

export default function App({
  recipe = DEFAULT_WORLD,
  changes,
}: {
  recipe?: SeededWorldOptions;
  changes?: WorldChanges;
}) {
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
    const plan = compileSeededWorld(recipe);
    if (!plan.coastal) throw new Error("Dust requires a coastal recipe");
    const edits = createWorldEdits(plan.key, changes);
    const carPose = computeSplineSpawnPose(plan.bridge, 3, 0, scrapLowestTireY, 0.05);
    const actor = plan.point(plan.ring.at(0).pos[plan.axis === "x" ? 0 : 2] - 4, 3, 9 + ACTOR_GROUND_CLEARANCE);
    const roadside = (s: number): V3 => {
      const { pos, left } = plan.ring.at(s);
      const x = pos[0] + 8 * left[0],
        z = pos[2] + 8 * left[2];
      return [x, plan.ground(x, z) + 0.9, z];
    };
    const pump = roadside(24);
    const shore = plan.diameter / 2;
    const salvageTargets: SalvageTargetSpec[] = [
      {
        id: "salvage-surf-a",
        position: plan.point(shore + 18, 34, 0.25),
        radiusM: 0.85,
        color: "#b45309",
        seed: 17,
        buoyant: true,
      },
      {
        id: "salvage-surf-b",
        position: plan.point(shore + 32, 62, 0.25),
        radiusM: 0.95,
        color: "#0f766e",
        seed: 29,
        buoyant: true,
      },
      {
        id: "salvage-cove-c",
        position: plan.point(shore + 14, -48, 0.25),
        radiusM: 0.9,
        color: "#c2410c",
        seed: 41,
        buoyant: true,
      },
      { id: "salvage-ring-d", position: roadside(55), radiusM: 0.85, color: "#9a8c7a", seed: 53, buoyant: false },
      { id: "salvage-ring-e", position: roadside(106), radiusM: 0.88, color: "#64748b", seed: 67, buoyant: false },
      { id: "salvage-ring-f", position: roadside(178), radiusM: 0.92, color: "#a8a29e", seed: 83, buoyant: false },
    ];
    return {
      plan,
      edits,
      actor,
      carPose,
      pump,
      salvageTargets,
    };
  }, [scrapLowestTireY, recipe, changes]);

  return (
    <>
      <Game worldEdits={world.edits} skybox="day" dropSpawn disabledKeys={{ flip: true }}>
        <SeededLandscape plan={world.plan} edits={world.edits} />
        <Water
          size={[1440, 1440]}
          segments={160}
          seed={world.plan.seed}
          wavelength={20}
          amplitude={0.38}
          steepness={0.75}
        />
        <Actor ref={actorRef} position={world.actor} view="fps" />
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
        <Firearm initialArchetype="rpg" />
        <Toolgun actorRef={actorRef} worldEdits={world.edits} />
        <Hud />
      </Game>
      <IslandSalvageHud signals={signals} />
      <WorldProvider world={kolmoWorld}><IslandRadar plan={world.plan} /></WorldProvider>
    </>
  );
}
