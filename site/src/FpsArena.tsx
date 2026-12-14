import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { Actor, BreakableJunk, Firearm, Game, useStrictModeDispose } from "@pinkaphant/kolmo";
import { RigidBody } from "@react-three/rapier";

type Vec3 = [number, number, number];
const CORE_R = 0.85;
const ACTOR_SPAWN: Vec3 = [0, 1.3, 3];
const DISABLED_KEYS = { toggleView: true } as const;
const CORES: readonly Vec3[] = [
  [0, 1.5, -5],
  [-5, 2.8, -11],
  [5, 2, -14],
  [-3, 1.7, -22],
  [5, 3.8, -25],
];

type PaletteKey = "floor" | "endWall" | "sideWall" | "pillar" | "beam" | "pedCol" | "pedCap";

interface ArenaBlockSpec {
  readonly key: string;
  readonly at: Vec3;
  readonly size: Vec3;
  readonly palette: PaletteKey;
}

const ARENA_BLOCKS: readonly ArenaBlockSpec[] = (() => {
  const blocks: ArenaBlockSpec[] = [
    { key: "floor", at: [0, -0.5, -12], size: [20, 1, 38], palette: "floor" },
    { key: "north", at: [0, 4, -31], size: [20, 8, 1], palette: "endWall" },
    { key: "south", at: [0, 4, 7], size: [20, 8, 1], palette: "endWall" },
    { key: "west", at: [-10, 3, -12], size: [1, 6, 38], palette: "sideWall" },
    { key: "east", at: [10, 3, -12], size: [1, 6, 38], palette: "sideWall" },
  ];
  for (const z of [-6, -17, -28]) {
    blocks.push(
      { key: `pil-l-${z}`, at: [-8.9, 3, z], size: [1.1, 6, 1.5], palette: "pillar" },
      { key: `pil-r-${z}`, at: [8.9, 3, z], size: [1.1, 6, 1.5], palette: "pillar" },
      { key: `beam-${z}`, at: [0, 6.3, z], size: [19, 0.65, 1.5], palette: "beam" },
    );
  }
  CORES.forEach((pos, idx) => {
    const h = Math.max(0.3, pos[1] - CORE_R - 0.12);
    blocks.push(
      { key: `ped-col-${idx}`, at: [pos[0], h * 0.5, pos[2]], size: [0.7, h, 0.7], palette: "pedCol" },
      { key: `ped-cap-${idx}`, at: [pos[0], h + 0.06, pos[2]], size: [1.0, 0.12, 1.0], palette: "pedCap" },
    );
  });
  return blocks;
})();

const PALETTE_HEX: Record<PaletteKey, string> = {
  floor: "#38545b",
  endWall: "#263b49",
  sideWall: "#294752",
  pillar: "#d37751",
  beam: "#475f64",
  pedCol: "#1d2f38",
  pedCap: "#2a414d",
};

function ArenaStructure() {
  const materials = useMemo(() => {
    const entries = {} as Record<PaletteKey, THREE.MeshStandardMaterial>;
    for (const [k, hex] of Object.entries(PALETTE_HEX) as [PaletteKey, string][]) {
      entries[k] = new THREE.MeshStandardMaterial({ color: hex });
    }
    return entries;
  }, []);

  useStrictModeDispose(materials, (stale) => {
    for (const mat of Object.values(stale)) {
      mat.dispose();
    }
  });

  return (
    <RigidBody type="fixed" colliders="cuboid">
      {ARENA_BLOCKS.map((b) => (
        <mesh
          key={b.key}
          position={b.at}
          material={materials[b.palette]}
          dispose={null}
          receiveShadow
          castShadow
        >
          <boxGeometry args={b.size} />
        </mesh>
      ))}
    </RigidBody>
  );
}

export default function FpsArena() {
  const [round, setRound] = useState(0);
  const [hits, setHits] = useState(0);
  const won = hits === CORES.length;
  useEffect(() => {
    if (won && document.pointerLockElement) document.exitPointerLock();
  }, [won]);

  return (
    <main style={{ height: "100dvh", position: "relative", background: "#09202d" }}>
      <Game
        skybox="dusk"
        dropSpawn={false}
        webMcp={false}
        touchControls="auto"
        disabledKeys={DISABLED_KEYS}
      >
        <Actor position={ACTOR_SPAWN} view="fps" />
        <Firearm onFoot enabled={!won} />
        <ArenaStructure />
        <group key={round}>
          {CORES.map((pos, i) => (
            <BreakableJunk
              key={i}
              position={pos}
              radiusM={CORE_R}
              color="#35ffb1"
              fixed
              seed={i + 1}
              breakSpeed={Infinity}
              onBreak={() => setHits((n) => n + 1)}
            />
          ))}
        </group>
      </Game>
      <aside
        data-kolmo-hud="true"
        style={{
          position: "absolute",
          top: "calc(max(12px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 0px))",
          left: "max(12px, env(safe-area-inset-left))",
          maxWidth: "min(360px, calc(100vw - 124px))",
          pointerEvents: "none",
          background: "#0a1b22e8",
          borderLeft: "3px solid #35ffb1",
          borderRadius: 6,
          padding: "8px 14px",
          color: "white",
          fontFamily: "system-ui, -apple-system, sans-serif",
          zIndex: 95,
        }}
      >
        <strong style={{ fontSize: 13 }}>Core Vault · {hits} / {CORES.length}</strong>
        <div style={{ fontSize: 11.5, color: "#cbd5e1", marginTop: 2 }}>
          Shatter the green cores · Move, jump &amp; aim to fire
        </div>
      </aside>
      <span
        data-kolmo-hud="true"
        aria-hidden
        style={{
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%,-50%)",
          width: 5,
          height: 5,
          borderRadius: "50%",
          background: "white",
          boxShadow: "0 0 0 1px #122",
          pointerEvents: "none",
          zIndex: 95,
        }}
      />
      {won && (
        <button
          data-kolmo-hud="true"
          autoFocus
          type="button"
          style={{
            position: "absolute",
            top: "56%",
            left: "50%",
            transform: "translateX(-50%)",
            padding: "12px 20px",
            borderRadius: 10,
            border: "1px solid #35ffb1",
            background: "#0a1b22f2",
            color: "#f8fafc",
            fontSize: 14,
            fontWeight: 650,
            cursor: "pointer",
            zIndex: 140,
          }}
          onClick={() => {
            setHits(0);
            setRound((n) => n + 1);
          }}
        >
          Vault clear · Play again
        </button>
      )}
    </main>
  );
}
