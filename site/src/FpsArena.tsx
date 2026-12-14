import { useEffect, useState } from "react";
import { Actor, BreakableJunk, Firearm, Game } from "@pinkaphant/kolmo";
import { RigidBody } from "@react-three/rapier";

type Vec3 = [number, number, number];
const CORE_R = 0.85;
const cores: Vec3[] = [[0, 1.5, -5], [-5, 2.8, -11], [5, 2, -14], [-3, 1.7, -22], [5, 3.8, -25]];

function Block({ at, size, color }: { at: Vec3; size: Vec3; color: string }) {
  return (
    <RigidBody type="fixed" colliders="cuboid" position={at}>
      <mesh receiveShadow castShadow>
        <boxGeometry args={size} />
        <meshStandardMaterial color={color} />
      </mesh>
    </RigidBody>
  );
}

/** Dark column + cap so a core at `coreY` sits on architecture instead of hovering. */
function Pedestal({ at, coreY }: { at: [number, number]; coreY: number }) {
  const bottom = coreY - CORE_R - 0.12;
  const h = Math.max(0.3, bottom);
  return (
    <>
      <Block at={[at[0], h / 2, at[1]]} size={[0.7, h, 0.7]} color="#1d2f38" />
      <Block at={[at[0], h + 0.06, at[1]]} size={[1.0, 0.12, 1.0]} color="#2a414d" />
    </>
  );
}

export default function FpsArena() {
  const [round, setRound] = useState(0);
  const [hits, setHits] = useState(0);
  const won = hits === cores.length;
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
        disabledKeys={{ toggleView: true }}
      >
        <Actor position={[0, 1.3, 3]} view="fps" />
        <Firearm onFoot enabled={!won} />
        <Block at={[0, -0.5, -12]} size={[20, 1, 38]} color="#38545b" />
        <Block at={[0, 4, -31]} size={[20, 8, 1]} color="#263b49" />
        <Block at={[0, 4, 7]} size={[20, 8, 1]} color="#263b49" />
        {[-1, 1].map((side) => (
          <Block key={side} at={[side * 10, 3, -12]} size={[1, 6, 38]} color="#294752" />
        ))}
        {[-6, -17, -28].map((z) => (
          <group key={z}>
            {[-1, 1].map((side) => (
              <Block key={side} at={[side * 8.9, 3, z]} size={[1.1, 6, 1.5]} color="#d37751" />
            ))}
            <Block at={[0, 6.3, z]} size={[19, 0.65, 1.5]} color="#475f64" />
          </group>
        ))}
        {cores.map((pos, i) => (
          <Pedestal key={`ped-${i}`} at={[pos[0], pos[2]]} coreY={pos[1]} />
        ))}
        <group key={round}>
          {cores.map((pos, i) => (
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
          maxWidth: "min(360px, calc(100vw - 24px))",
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
        <strong style={{ fontSize: 13 }}>Core Vault · {hits} / {cores.length}</strong>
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
            zIndex: 120,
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
