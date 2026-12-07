import { useEffect, useMemo, useRef } from "react";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  BreakableJunk,
  C12SinglePiece,
  Game,
  Hud,
  Radar,
  RoadRibbon,
  Settlement,
  Terrain,
  Toolgun,
  Vehicle,
  Water,
  compileKolmogorovCarBundle,
  computeSurfaceSpawnPose,
  radarFootprintsFromBatches,
  radarRoadFromSpline,
  settlementShoulderWidth,
  type EcctrlHandle,
} from "@pinkaphant/kolmo";
import { instanceBatches, planSettlement } from "@khr3/c12";
import { disposeKhrBundle } from "@khr3/core";
import { frontage, roadFromPoints, type V3 } from "@khr3/roads";

function sampleRapierHeightfield(
  fn: (x: number, z: number) => number,
  minX: number,
  minZ: number,
  sizeX: number,
  sizeZ: number,
  segments: number,
): Float32Array {
  const stride = segments + 1;
  const out = new Float32Array(stride * stride);
  for (let col = 0; col <= segments; col++) {
    const x = minX + (col / segments) * sizeX;
    for (let row = 0; row <= segments; row++) {
      const z = minZ + (row / segments) * sizeZ;
      out[col * stride + row] = fn(x, z);
    }
  }
  return out;
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const scrapCarBundle = useMemo(() => compileKolmogorovCarBundle(0xbfa4d5ac), []);
  useEffect(() => () => disposeKhrBundle(scrapCarBundle, { disposeTemplate: true }), [scrapCarBundle]);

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

    const heights = sampleRapierHeightfield(islandHeight, -192, -192, 384, 384, 128);
    const carPose = computeSurfaceSpawnPose(islandHeight, 12, 6, 0.55, -0.62, 0.04);
    const actor: [number, number, number] = [6, islandHeight(6, 10) + ACTOR_GROUND_CLEARANCE, 10];
    const lots = frontage(road, { spacing: 24, setback: 6 });
    const depotLot = lots[0];
    const canopy: [number, number, number] = depotLot
      ? [depotLot.front[0], depotLot.groundY, depotLot.front[2]]
      : [-24, islandHeight(-24, -6), -6];
    const pump: [number, number, number] = depotLot
      ? [depotLot.front[0] + depotLot.facing[0] * 2.2, depotLot.groundY, depotLot.front[2] + depotLot.facing[2] * 2.2]
      : [-21, islandHeight(-21, -6), -6];
    const shoreSalvageA: [number, number, number] = [84, 0.35, 44];
    const shoreSalvageB: [number, number, number] = [92, 0.35, 34];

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
      shoreSalvageA,
      shoreSalvageB,
      radarSpec,
    };
  }, []);

  return (
    <>
      <Game skybox="day" dropSpawn>
        <Terrain heights={world.heights} segments={128} size={[384, 384]} color="#59503f" />
        <Water size={[576, 576]} segments={96} seed={11} wavelength={20} amplitude={0.38} steepness={0.75} />
        <RoadRibbon road={world.road} />
        <Settlement batches={world.batches} />
        <Actor ref={actorRef} position={world.actor} />
        <Vehicle
          id="scrap"
          label="Scrap Hatchback"
          bundle={scrapCarBundle}
          buoyant
          position={world.carPose.position}
          quaternion={world.carPose.quaternion}
        />
        <C12SinglePiece kind="FoundationSquare" position={world.canopy} yawStep={0} />
        <C12SinglePiece kind="Roof" position={[world.canopy[0], world.canopy[1] + 3.0, world.canopy[2]]} yawStep={0} />
        <C12SinglePiece kind="Wall" position={world.pump} yawStep={3} />
        <BreakableJunk id="salvage-a" position={world.shoreSalvageA} radiusM={0.85} massKg={45} color="#b45309" seed={17} />
        <BreakableJunk id="salvage-b" position={world.shoreSalvageB} radiusM={0.95} massKg={55} color="#0f766e" seed={29} />
        <Toolgun actorRef={actorRef} />
        <Hud />
      </Game>
      <Radar spec={world.radarSpec} />
    </>
  );
}
