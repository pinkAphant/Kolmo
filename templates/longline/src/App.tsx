import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  ActorTrait,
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
  compileKolmogorovCarBundle,
  computeBundleLowestTireY,
  computeSplineSpawnPose,
  kolmoActions,
  radarRoadFromSpline,
  readPilotTelemetry,
  useKolmogorovRecipeBundle,
  useStrictModeDispose,
  useWorld,
  type EcctrlHandle,
  type KolmoRoadLike,
  type PilotLiveTelemetry,
} from "@pinkaphant/kolmo";
import { disposeKhrBundle, type KhrAssetBundle } from "@khr3/core";
import {
  CHUNK_SEGMENTS,
  CHUNK_SIZE,
  HighwayChunkCache,
  SWAP_VEHICLES,
  buildActiveHighwayWindow,
  buildSectorRoad,
  type HighwayStopSpec,
} from "./highway.js";

function findRoadArcAtZ(road: KolmoRoadLike, targetZ: number): number {
  const samples = road.samples;
  if (!samples || samples.length < 2) {
    return Math.max(8, Math.min(road.length - 8, road.length * 0.5));
  }
  const n = samples.length;
  let bestS = road.length * 0.5;
  let bestErr = Infinity;
  for (let i = 0; i < n - 1; i++) {
    const a = samples[i]!;
    const b = samples[i + 1]!;
    const az = a.pos[2];
    const bz = b.pos[2];
    const sa = a.s ?? (i / (n - 1)) * road.length;
    const sb = b.s ?? ((i + 1) / (n - 1)) * road.length;
    const minZ = Math.min(az, bz);
    const maxZ = Math.max(az, bz);
    if (targetZ >= minZ && targetZ <= maxZ) {
      const span = bz - az;
      const t = Math.abs(span) > 1e-4 ? Math.max(0, Math.min(1, (targetZ - az) / span)) : 0;
      bestS = sa + (sb - sa) * t;
      bestErr = 0;
      break;
    }
    const err = Math.abs(az - targetZ);
    if (err < bestErr) {
      bestErr = err;
      bestS = sa;
    }
  }
  const last = samples[n - 1]!;
  if (Math.abs(last.pos[2] - targetZ) < bestErr) {
    bestS = last.s ?? road.length;
  }
  return Math.max(8, Math.min(Math.max(8, road.length - 8), bestS));
}

function HighwayDirector({
  startZ,
  corridorRoad,
  stops,
  starterLowestTireY,
  sectorZRef,
  onSectorChange,
  hudRef,
}: {
  startZ: number;
  corridorRoad: KolmoRoadLike;
  stops: readonly HighwayStopSpec[];
  starterLowestTireY: number;
  sectorZRef: React.RefObject<number>;
  onSectorChange: (sectorZ: number) => void;
  hudRef: React.RefObject<HTMLSpanElement | null>;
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
  const visitedStopsRef = useRef<Set<string>>(new Set());
  const statsRef = useRef({ peakKmh: 0, lastHudText: "" });
  const tireLowestByIdRef = useRef<Map<string, number>>(new Map());
  const corridorRef = useRef(corridorRoad);
  corridorRef.current = corridorRoad;
  const stopsRef = useRef(stops);
  stopsRef.current = stops;

  useEffect(() => {
    const map = tireLowestByIdRef.current;
    map.set("gt", starterLowestTireY);
    for (let i = 0; i < stops.length; i++) {
      const sv = stops[i]!.swapVehicle;
      map.set(sv.id, sv.lowestTireY);
    }
  }, [stops, starterLowestTireY]);

  useEffect(() => {
    const recoverToRoad = () => {
      const actorEnt = world.queryFirst(ActorTrait);
      const pilotedVeh =
        (actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined) ??
        world.queryFirst(VehicleTrait);
      if (!pilotedVeh || !pilotedVeh.isAlive()) return;
      const vData = pilotedVeh.get(VehicleTrait);
      const vh = vData?.handle;
      const curZ =
        vh && vh.currQuat.lengthSq() > 0.5 && (vh.currPos.x !== 0 || vh.currPos.y !== 0 || vh.currPos.z !== 0)
          ? vh.currPos.z
          : vh?.body
            ? vh.body.translation().z
            : startZ;
      const activeRoad = corridorRef.current;
      const sRecover = findRoadArcAtZ(activeRoad, curZ);
      const tireY = (vData?.id ? tireLowestByIdRef.current.get(vData.id) : undefined) ?? starterLowestTireY;
      const recoveryPose = computeSplineSpawnPose(activeRoad, sRecover, 0, tireY, 0.03);
      kolmoActions(world).resetVehicle(rapierWorld, pilotedVeh, recoveryPose);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (document.documentElement.dataset.kolmoMenuOpen === "true") return;
      if (e.code !== "KeyR" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      recoverToRoad();
    };
    const onRecoverEvent = () => recoverToRoad();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("kolmo:highway-recover", onRecoverEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("kolmo:highway-recover", onRecoverEvent);
    };
  }, [world, rapierWorld, startZ, starterLowestTireY]);

  useFrame((state) => {
    const tel = readPilotTelemetry(world, scratch.current);
    const hasPilotPos = tel.position[0] !== 0 || tel.position[1] !== 0 || tel.position[2] !== 0;
    const z = hasPilotPos ? tel.position[2] : state.camera.position.z;

    const nextSectorZ = Math.floor(z / CHUNK_SIZE);
    if (nextSectorZ !== sectorZRef.current) {
      sectorZRef.current = nextSectorZ;
      onSectorChange(nextSectorZ);
    }

    if (tel.mode !== "foot" && tel.speedKmh > statsRef.current.peakKmh) {
      statsRef.current.peakKmh = tel.speedKmh;
    }

    const activeStops = stopsRef.current;
    for (let i = 0; i < activeStops.length; i++) {
      const stop = activeStops[i]!;
      if (visitedStopsRef.current.has(stop.key)) continue;
      const dx = tel.position[0] - stop.canopyPos[0];
      const dz = tel.position[2] - stop.canopyPos[2];
      if (dx * dx + dz * dz < 26 * 26) {
        visitedStopsRef.current.add(stop.key);
      }
    }

    const distKm = Math.max(0, (z - startZ) * 0.001);
    const tenths = Math.round(distKm * 10);
    const whole = Math.floor(tenths / 10);
    const frac = tenths % 10;
    const distStr = `${String(whole).padStart(3, "0")}.${frac} km`;
    const peakStr = `${Math.round(statsRef.current.peakKmh)} km/h`;
    const nextText = `Highway +Z · ${distStr} · Peak ${peakStr} · Stops ${visitedStopsRef.current.size}`;

    if (nextText !== statsRef.current.lastHudText) {
      statsRef.current.lastHudText = nextText;
      const el = hudRef.current;
      if (el !== null) {
        el.textContent = nextText;
      }
    }
  });

  return null;
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const hudRef = useRef<HTMLSpanElement>(null);
  const cacheRef = useRef<HighwayChunkCache | null>(null);
  if (cacheRef.current === null) {
    cacheRef.current = new HighwayChunkCache(9);
  }

  const starterCarBundle = useKolmogorovRecipeBundle("group-b-rally");
  const starterLowestTireY = useMemo(() => computeBundleLowestTireY(starterCarBundle), [starterCarBundle]);

  const starter = useMemo(() => {
    const startRoad = buildSectorRoad(0, 1);
    const carPose = computeSplineSpawnPose(startRoad, 36, 0, starterLowestTireY, 0.03);
    const s0 = startRoad.at(36);
    const lx = s0.left?.[0] ?? 1;
    const lz = s0.left?.[2] ?? 0;
    const actorPos: [number, number, number] = [
      s0.pos[0] + lx * 3.2,
      s0.pos[1] + ACTOR_GROUND_CLEARANCE,
      s0.pos[2] + lz * 3.2,
    ];
    const startSectorZ = Math.floor(carPose.position[2] / CHUNK_SIZE);
    return { carPose, actorPos, startZ: carPose.position[2], startSectorZ };
  }, [starterLowestTireY]);

  const [sectorZ, setSectorZ] = useState(starter.startSectorZ);
  const [stripHidden, setStripHidden] = useState(false);
  const sectorZRef = useRef(sectorZ);

  const precompiledSwaps = useMemo(() => {
    const bundlesByGene = new Map<number, KhrAssetBundle>();
    const lowestTireYByGene = new Map<number, number>();
    for (const spec of SWAP_VEHICLES) {
      const bundle = compileKolmogorovCarBundle(spec.gene);
      bundlesByGene.set(spec.gene, bundle);
      lowestTireYByGene.set(spec.gene, computeBundleLowestTireY(bundle));
    }
    return { bundlesByGene, lowestTireYByGene };
  }, []);

  useStrictModeDispose(precompiledSwaps, (stale) => {
    for (const b of stale.bundlesByGene.values()) {
      disposeKhrBundle(b, { disposeTemplate: true });
    }
  });

  const activeWindow = useMemo(
    () => buildActiveHighwayWindow(sectorZ, cacheRef.current!, precompiledSwaps.lowestTireYByGene),
    [sectorZ, precompiledSwaps.lowestTireYByGene],
  );

  const radarSpec = useMemo(
    () => ({
      range: 180,
      headingUp: true,
      roads: [radarRoadFromSpline(activeWindow.corridorRoad, { id: `highway-z-${sectorZ}`, maxStep: 12 })],
    }),
    [activeWindow.corridorRoad, sectorZ],
  );

  return (
    <>
      <Game skybox="dusk" dropSpawn disabledKeys={{ flip: true }}>
        <HighwayDirector
          startZ={starter.startZ}
          corridorRoad={activeWindow.corridorRoad}
          stops={activeWindow.stops}
          starterLowestTireY={starterLowestTireY}
          sectorZRef={sectorZRef}
          onSectorChange={setSectorZ}
          hudRef={hudRef}
        />
        {activeWindow.chunks.map((chunk) => (
          <Terrain
            key={chunk.key}
            heights={chunk.heights}
            segments={CHUNK_SEGMENTS}
            size={[CHUNK_SIZE, CHUNK_SIZE]}
            position={chunk.position}
            color="#6e5842"
            road={activeWindow.corridorRoad}
          />
        ))}
        <RoadRibbon road={activeWindow.corridorRoad} />
        {activeWindow.stops.map((stop) => {
          const swapBundle = precompiledSwaps.bundlesByGene.get(stop.swapVehicle.gene);
          return (
            <Fragment key={stop.key}>
              <Settlement batches={stop.batches} buildings={stop.buildings} skinTheme="diner" />
              {swapBundle && (
                <Vehicle
                  id={stop.swapVehicle.id}
                  label={stop.swapVehicle.label}
                  bundle={swapBundle}
                  position={stop.swapVehicle.pose.position}
                  quaternion={stop.swapVehicle.pose.quaternion}
                />
              )}
            </Fragment>
          );
        })}
        <Vehicle
          id="gt"
          label="Group B Rally"
          bundle={starterCarBundle}
          defaultPiloted
          position={starter.carPose.position}
          quaternion={starter.carPose.quaternion}
        />
        <Actor ref={actorRef} view="tps" position={starter.actorPos} />
        <Firearm />
        <Toolgun actorRef={actorRef} />
        <Hud />
      </Game>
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
          ref={hudRef}
          style={{
            display: stripHidden ? "none" : undefined,
            color: "oklch(80% 0.165 78)",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          Highway +Z · 000.0 km · Peak 0 km/h
        </span>
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            window.dispatchEvent(new CustomEvent("kolmo:highway-recover"));
          }}
          style={{
            display: stripHidden ? "none" : undefined,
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
          Recover
        </button>
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            setStripHidden((h) => !h);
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
          {stripHidden ? "Highway ▾" : "✕"}
        </button>
      </div>
      <Radar spec={radarSpec} />
    </>
  );
}
