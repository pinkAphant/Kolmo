import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  Game,
  Hud,
  Radar,
  RoadRibbon,
  Settlement,
  Terrain,
  Toolgun,
  Vehicle,
  computeSplineSpawnPose,
  radarFootprintsFromBatches,
  radarRoadFromSpline,
  settlementShoulderWidth,
  type EcctrlHandle,
} from "@pinkaphant/kolmo";
import {
  compileKolmogorovCarBundle,
  createInitialPopulation,
  decodeCurveLutByte,
  encodeCurveLutByte,
  formatKolmogorovGene,
  parseKolmogorovGene,
  runBoxCarTournament,
} from "@pinkaphant/kolmo/cars";
import {
  createAssetVault,
  loadVaultGlbBundle,
  type VaultAssetEntry,
} from "@pinkaphant/kolmo/vault";
import { instanceBatches, planSettlement } from "@khr3/c12";
import { disposeKhrBundle, type KhrAssetBundle } from "@khr3/core";
import { makeTerrain, roadFromPoints, sampleRapierHeightfield, type V3 } from "@khr3/roads";

interface ActiveSpawn {
  readonly id: string;
  readonly label: string;
  readonly bundle: KhrAssetBundle;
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

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);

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
    const lx = s0.left?.[0] ?? 1;
    const lz = s0.left?.[2] ?? 0;
    const spec = {
      range: 144,
      headingUp: true,
      roads: [radarRoadFromSpline(builtRoad, { id: "mile-high-speedway", maxStep: 8 })],
      footprints: radarFootprintsFromBatches(c12Batches),
    };
    return {
      road: builtRoad,
      heights: hf,
      batches: c12Batches,
      radarSpec: spec,
      spawnPose,
      actorPos: [
        s0.pos[0] + lx * 4.0,
        s0.pos[1] + ACTOR_GROUND_CLEARANCE,
        s0.pos[2] + lz * 4.0,
      ] as [number, number, number],
    };
  }, []);

  const [vaultUrl] = useState(() =>
    (
      ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_KOLMO_VAULT_URL) ??
      ""
    ).trim(),
  );
  const [vaultCars, setVaultCars] = useState<readonly VaultAssetEntry[]>([]);
  const [selectedVaultKey, setSelectedVaultKey] = useState("");
  const [geneInput, setGeneInput] = useState("0xBFA4D5AC");
  const [torqueIdx, setTorqueIdx] = useState(2);
  const [gripIdx, setGripIdx] = useState(1);
  const [evoGen, setEvoGen] = useState(0);
  const [evoPop, setEvoPop] = useState<Uint32Array>(() => createInitialPopulation(777, 8, [0xbfa4d5ac]));
  const [statusInfo, setStatusInfo] = useState("GEN 0 · 0xBFA4D5AC · [TAB] SI GATE");

  useEffect(() => {
    if (!vaultUrl) return;
    let cancelled = false;
    const client = createAssetVault(vaultUrl);
    client
      .list("cars")
      .then((entries) => {
        if (cancelled) return;
        const glbs = entries.filter((e) => /\.glb$/i.test(e.key));
        setVaultCars(glbs);
        if (glbs[0]) setSelectedVaultKey(glbs[0].key);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [vaultUrl]);

  const tuneByte = useMemo(
    () => encodeCurveLutByte(torqueIdx & 3, ((gripIdx & 3) << 2) & 0x0f),
    [torqueIdx, gripIdx],
  );
  const tuneInfo = useMemo(() => decodeCurveLutByte(tuneByte), [tuneByte]);

  const [activeCar, setActiveCar] = useState<ActiveSpawn>(() => {
    const g = parseKolmogorovGene("0xBFA4D5AC") ?? 0xbfa4d5ac;
    return {
      id: "evo-starter",
      label: `BoxCar ${formatKolmogorovGene(g)}`,
      bundle: compileKolmogorovCarBundle(g, { tuneByte: 0x42 }),
    };
  });

  const activeCarMountsRef = useRef(0);
  useEffect(() => {
    const prevBundle = activeCar.bundle;
    activeCarMountsRef.current += 1;
    return () => {
      activeCarMountsRef.current -= 1;
      queueMicrotask(() => {
        if (activeCarMountsRef.current === 0) {
          disposeKhrBundle(prevBundle, { disposeTemplate: true });
        }
      });
    };
  }, [activeCar.bundle]);

  const handleSpawnVault = useCallback(
    async (key: string) => {
      if (!key) return;
      setSelectedVaultKey(key);
      setStatusInfo(`Loading ${key}...`);
      try {
        const res = await loadVaultGlbBundle(key, { baseUrl: vaultUrl, kind: "vehicle" });
        const label = key.split("/").pop()?.replace(/\.glb$/i, "") || key;
        setStatusInfo(`VAULT · ${label}`);
        setActiveCar({
          id: `vault-${label}-${Date.now()}`,
          label,
          bundle: res.bundle,
        });
      } catch (err) {
        setStatusInfo(`Vault error: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [vaultUrl],
  );

  const handleSpawnGene = useCallback(
    (geneStr: string) => {
      const parsed = parseKolmogorovGene(geneStr) ?? 0xbfa4d5ac;
      const hex = formatKolmogorovGene(parsed);
      setGeneInput(hex);
      setStatusInfo(`GENE · ${hex}`);
      setActiveCar({
        id: `gene-${hex}-${Date.now()}`,
        label: `Gene ${hex}`,
        bundle: compileKolmogorovCarBundle(parsed, { tuneByte }),
      });
    },
    [tuneByte],
  );

  const handleEvolve = useCallback(() => {
    const res = runBoxCarTournament(evoPop, evoGen + 1, 777, { tuneByte, mutationRate: 0.12 });
    setEvoGen(res.generation);
    setEvoPop(res.nextGenes);
    setGeneInput(res.championHex);
    setStatusInfo(`GEN ${res.generation} · ${res.championHex} (${res.championFitness} pts)`);
    setActiveCar({
      id: `evo-${res.generation}-${res.championHex}`,
      label: `Champ ${res.championHex}`,
      bundle: compileKolmogorovCarBundle(res.championGene, { tuneByte }),
    });
  }, [evoPop, evoGen, tuneByte]);

  return (
    <>
      <Game skybox="day" dropSpawn>
        <Terrain heights={world.heights} segments={160} size={[576, 576]} color="#4a5842" />
        <RoadRibbon road={world.road} />
        <Settlement batches={world.batches} />
        <Vehicle
          id={activeCar.id}
          label={activeCar.label}
          bundle={activeCar.bundle}
          position={world.spawnPose.position}
          quaternion={world.spawnPose.quaternion}
        />
        <Actor ref={actorRef} position={world.actorPos} />
        <Toolgun actorRef={actorRef} />
        <Hud />
      </Game>

      <aside
        style={{
          position: "fixed",
          top: 12,
          right: 12,
          zIndex: 12,
          width: 310,
          display: "flex",
          flexDirection: "column",
          gap: 6,
          padding: 9,
          borderRadius: 2,
          border: "1px solid oklch(27% 0.010 265)",
          background: "oklch(16.5% 0.008 265 / 0.94)",
          color: "oklch(94% 0.008 85)",
          font: '500 11px/1.35 "IBM Plex Mono", ui-monospace, monospace',
          fontVariantNumeric: "tabular-nums",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ color: "oklch(80% 0.165 78)", fontWeight: 700 }}>MILE HIGH SPEEDWAY // KHR3</span>
          <span style={{ color: "oklch(78% 0.135 205)" }}>[TAB] STUDIO · [E] DRIVE</span>
        </div>

        {vaultCars.length > 0 ? (
          <div style={{ display: "flex", gap: 4 }}>
            <select
              value={selectedVaultKey}
              onChange={(e) => void handleSpawnVault(e.target.value)}
              style={{
                flex: 1,
                minWidth: 0,
                padding: "4px 6px",
                borderRadius: 2,
                border: "1px solid oklch(27% 0.010 265)",
                background: "oklch(21% 0.009 265)",
                color: "oklch(94% 0.008 85)",
                font: "inherit",
              }}
            >
              {vaultCars.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.key}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleSpawnVault(selectedVaultKey)}
              style={{
                padding: "4px 8px",
                borderRadius: 2,
                border: "1px solid oklch(80% 0.165 78)",
                background: "oklch(21% 0.009 265)",
                color: "oklch(80% 0.165 78)",
                font: "inherit",
                cursor: "pointer",
              }}
            >
              VAULT
            </button>
          </div>
        ) : null}

        <div style={{ display: "flex", gap: 4 }}>
          <input
            type="text"
            value={geneInput}
            onChange={(e) => setGeneInput(e.target.value)}
            style={{
              width: 96,
              padding: "4px 6px",
              borderRadius: 2,
              border: "1px solid oklch(27% 0.010 265)",
              background: "oklch(21% 0.009 265)",
              color: "oklch(79% 0.150 158)",
              font: "inherit",
            }}
          />
          <button
            type="button"
            onClick={() => handleSpawnGene(geneInput)}
            style={{
              padding: "4px 7px",
              borderRadius: 2,
              border: "1px solid oklch(27% 0.010 265)",
              background: "oklch(21% 0.009 265)",
              color: "oklch(94% 0.008 85)",
              font: "inherit",
              cursor: "pointer",
            }}
          >
            GENE
          </button>
          <button
            type="button"
            onClick={handleEvolve}
            style={{
              flex: 1,
              padding: "4px 7px",
              borderRadius: 2,
              border: "1px solid oklch(78% 0.135 205)",
              background: "oklch(21% 0.009 265)",
              color: "oklch(78% 0.135 205)",
              font: "inherit",
              cursor: "pointer",
            }}
          >
            EVOLVE
          </button>
        </div>

        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <select
            value={torqueIdx}
            onChange={(e) => setTorqueIdx(Number(e.target.value))}
            style={{
              flex: 1,
              padding: "3px 4px",
              borderRadius: 2,
              border: "1px solid oklch(27% 0.010 265)",
              background: "oklch(21% 0.009 265)",
              color: "oklch(94% 0.008 85)",
              font: "inherit",
            }}
          >
            <option value={0}>Torque: Nat-Asp</option>
            <option value={1}>Torque: Crawler</option>
            <option value={2}>Torque: Twin-Turbo</option>
            <option value={3}>Torque: Screamer</option>
          </select>
          <select
            value={gripIdx}
            onChange={(e) => setGripIdx(Number(e.target.value))}
            style={{
              flex: 1,
              padding: "3px 4px",
              borderRadius: 2,
              border: "1px solid oklch(27% 0.010 265)",
              background: "oklch(21% 0.009 265)",
              color: "oklch(94% 0.008 85)",
              font: "inherit",
            }}
          >
            <option value={0}>Grip: Street 1.0x</option>
            <option value={1}>Grip: Semi-Slick 1.12x</option>
            <option value={2}>Grip: Track 1.24x</option>
            <option value={3}>Grip: Gravel 0.86x</option>
          </select>
        </div>

        <div style={{ color: "oklch(66% 0.010 265)", fontSize: 10 }}>
          {statusInfo} · LUT 0x{tuneByte.toString(16).toUpperCase().padStart(2, "0")} ({tuneInfo.tractionLabel})
        </div>
      </aside>

      <Radar spec={world.radarSpec} />
    </>
  );
}
