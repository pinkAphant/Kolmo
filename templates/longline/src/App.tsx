import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  Game,
  Hud,
  Prop,
  Radar,
  RoadRibbon,
  Terrain,
  Toolgun,
  Vehicle,
  computeSplineSpawnPose,
  radarRoadFromSpline,
  type EcctrlHandle,
} from "@pinkaphant/kolmo";
import {
  CHUNK_SEGMENTS,
  CHUNK_SIZE,
  HighwayChunkCache,
  VAULT,
  buildActiveHighwayWindow,
  buildSectorRoad,
} from "./highway.js";

function SectorStreamer({
  startZ,
  sectorZRef,
  cameraZRef,
  odometerRef,
}: {
  startZ: number;
  sectorZRef: React.RefObject<number>;
  cameraZRef: React.RefObject<number>;
  odometerRef: React.RefObject<HTMLSpanElement | null>;
}) {
  const lastKmTenthsRef = useRef(-1);

  useFrame((state) => {
    const z = state.camera.position.z;
    cameraZRef.current = z;
    const nextSectorZ = Math.floor(z / CHUNK_SIZE);
    if (nextSectorZ !== sectorZRef.current) {
      sectorZRef.current = nextSectorZ;
      window.dispatchEvent(new CustomEvent("kolmo:highway-sector", { detail: nextSectorZ }));
    }

    const distKm = Math.max(0, (z - startZ) * 0.001);
    const tenths = Math.round(distKm * 10);
    if (tenths !== lastKmTenthsRef.current) {
      lastKmTenthsRef.current = tenths;
      const el = odometerRef.current;
      if (el !== null) {
        const whole = Math.floor(tenths / 10);
        const frac = tenths % 10;
        el.textContent = `${String(whole).padStart(3, "0")}.${frac} km`;
      }
    }
  });

  return null;
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const odometerRef = useRef<HTMLSpanElement>(null);
  const cacheRef = useRef<HighwayChunkCache | null>(null);
  if (cacheRef.current === null) {
    cacheRef.current = new HighwayChunkCache(9);
  }

  const starter = useMemo(() => {
    const startRoad = buildSectorRoad(0, 1);
    const carPose = computeSplineSpawnPose(startRoad, 36, 0, -0.64, 0.04);
    const s0 = startRoad.at(36);
    const actorPos: [number, number, number] = [
      s0.pos[0] + s0.left[0] * 3.2,
      s0.pos[1] + ACTOR_GROUND_CLEARANCE,
      s0.pos[2] + s0.left[2] * 3.2,
    ];
    const startSectorZ = Math.floor(carPose.position[2] / CHUNK_SIZE);
    return { carPose, actorPos, startZ: carPose.position[2], startSectorZ };
  }, []);

  const [sectorZ, setSectorZ] = useState(starter.startSectorZ);
  const sectorZRef = useRef(sectorZ);
  const cameraZRef = useRef(starter.startZ);

  useEffect(() => {
    const onSector = (event: Event) => {
      const next = (event as CustomEvent<number>).detail;
      if (typeof next === "number") {
        setSectorZ(next);
      }
    };
    window.addEventListener("kolmo:highway-sector", onSector);
    return () => window.removeEventListener("kolmo:highway-sector", onSector);
  }, []);

  const activeWindow = useMemo(
    () => buildActiveHighwayWindow(sectorZ, cacheRef.current!),
    [sectorZ],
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
      <Game skybox="dusk" dropSpawn>
        <SectorStreamer
          startZ={starter.startZ}
          sectorZRef={sectorZRef}
          cameraZRef={cameraZRef}
          odometerRef={odometerRef}
        />
        {activeWindow.chunks.map((chunk) => (
          <Terrain
            key={chunk.key}
            heights={chunk.heights}
            segments={CHUNK_SEGMENTS}
            size={[CHUNK_SIZE, CHUNK_SIZE]}
            position={chunk.position}
            color="#6e5842"
          />
        ))}
        <RoadRibbon road={activeWindow.corridorRoad} />
        {activeWindow.stops.map((stop) => (
          <Fragment key={stop.key}>
            <Prop id={`${stop.key}-canopy`} src={`${VAULT}/city/gas-canopy-roof.glb`} position={stop.canopyPos} fixed />
            <Prop id={`${stop.key}-pump`} src={`${VAULT}/city/gas-pump-twin.glb`} position={stop.pumpPos} fixed />
            <Prop id={`${stop.key}-sign`} src={`${VAULT}/city/neon-petro-sign.glb`} position={stop.signPos} fixed />
            <Vehicle
              id={stop.swapVehicle.id}
              label={stop.swapVehicle.label}
              src={stop.swapVehicle.src}
              position={stop.swapVehicle.pose.position}
              quaternion={stop.swapVehicle.pose.quaternion}
            />
          </Fragment>
        ))}
        <Vehicle
          id="gt"
          label="Long-Haul Coupe"
          src={`${VAULT}/cars/toyota_supra_a80.glb`}
          position={starter.carPose.position}
          quaternion={starter.carPose.quaternion}
        />
        <Actor ref={actorRef} position={starter.actorPos} />
        <Toolgun
          src={`${VAULT}/weapons/kolmogorov_pistol.glb`}
          actorRef={actorRef}
          defaultArmedAsset={{
            id: "hatchback",
            name: "Kolmo Hatchback",
            src: `${VAULT}/cars/kolmogorov_hatchback.glb`,
            kind: "vehicle",
          }}
        />
        <Hud />
      </Game>
      <div
        style={{
          position: "fixed",
          top: 12,
          right: 12,
          zIndex: 10,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "7px 11px",
          borderRadius: 3,
          border: "1px solid oklch(27% 0.010 265)",
          background: "oklch(16.5% 0.008 265)",
          color: "oklch(94% 0.008 85)",
          font: '600 12px/1.35 "IBM Plex Mono", ui-monospace, monospace',
          fontVariantNumeric: "tabular-nums",
          pointerEvents: "none",
        }}
      >
        <span style={{ color: "oklch(66% 0.010 265)", fontSize: 11, letterSpacing: "0.06em" }}>HIGHWAY +Z</span>
        <span style={{ width: 1, height: 13, background: "oklch(27% 0.010 265)" }} />
        <span ref={odometerRef} style={{ color: "oklch(80% 0.165 78)", minWidth: 68 }}>
          000.0 km
        </span>
      </div>
      <Radar spec={radarSpec} />
    </>
  );
}
