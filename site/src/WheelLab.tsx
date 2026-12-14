import { useEffect, useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import * as THREE from "three";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import {
  buildWheelPuckGroup,
  DEFAULT_WHEEL_PUCK,
  WHEEL_LIBRARY_PRESETS,
  type WheelPresetId,
  type WheelPuckSpec,
} from "../../src/cad/wheelMaker.ts";

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (const m of mat) m.dispose();
    } else if (mat) {
      mat.dispose();
    }
  });
}

function Tire({ spec, x, side }: { spec: WheelPuckSpec; x: number; side: 1 | -1 }) {
  const group = useMemo(
    () => buildWheelPuckGroup(spec, side, side > 0 ? "Tire_L" : "Tire_R"),
    [spec, side],
  );
  useEffect(() => {
    return () => disposeObject3D(group);
  }, [group]);
  return <primitive object={group} position={[x, spec.radius * 1.1, 0]} />;
}

const SLIDERS: [keyof WheelPuckSpec, string, number, number, number][] = [
  ["sides", "Sides", 5, 24, 1],
  ["radius", "Radius (m)", 0.18, 0.85, 0.02],
  ["width", "Width (m)", 0.12, 0.55, 0.02],
  ["rimRatio", "Rim ratio", 0.35, 0.8, 0.02],
];

function WheelLab() {
  const [spec, setSpec] = useState<WheelPuckSpec>(DEFAULT_WHEEL_PUCK);
  const tris = spec.cullInnerBackface ? spec.sides * 3 : spec.sides * 4;
  return (
    <div style={{ position: "fixed", inset: 0, background: "#1d1f24", color: "#eee", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <Canvas camera={{ position: [2.2, 1.2, 2.2], fov: 40 }} dpr={[1, 1.75]} shadows>
        <ambientLight intensity={0.5} />
        <directionalLight position={[3, 5, 2]} intensity={2} castShadow />
        <Tire spec={spec} x={0.45} side={1} />
        <Tire spec={spec} x={-0.45} side={-1} />
        <mesh rotation-x={-Math.PI / 2} receiveShadow>
          <planeGeometry args={[8, 8]} />
          <meshStandardMaterial color="#2b2e35" />
        </mesh>
        <OrbitControls target={[0, spec.radius, 0]} />
      </Canvas>
      <div
        style={{
          position: "absolute",
          top: "max(12px, env(safe-area-inset-top))",
          left: "max(12px, env(safe-area-inset-left))",
          background: "rgba(11, 15, 23, 0.88)",
          border: "1px solid rgba(255, 255, 255, 0.14)",
          padding: 12,
          borderRadius: 10,
          width: 268,
          maxWidth: "calc(100vw - 24px)",
          maxHeight: "min(460px, calc(100dvh - 24px))",
          overflowY: "auto",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <b>Wheel Lab</b>
          <a
            href="./"
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "#fcd34d",
              padding: "4px 8px",
              borderRadius: 6,
              border: "1px solid rgba(252, 211, 77, 0.35)",
            }}
          >
            ← Back to Kolmo
          </a>
        </div>
        <div style={{ margin: "6px 0 10px", fontSize: 12.5, color: "#cbd5e1" }}>
          {tris} tris per tire · {tris * 4} for four
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
          {WHEEL_LIBRARY_PRESETS.map((p) => {
            const active = spec.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSpec({ ...spec, preset: p.id as WheelPresetId })}
                style={{
                  minHeight: 32,
                  padding: "4px 10px",
                  borderRadius: 6,
                  border: active ? "1px solid #fbbf24" : "1px solid rgba(255, 255, 255, 0.16)",
                  background: active ? "rgba(251, 191, 36, 0.18)" : "rgba(22, 28, 40, 0.9)",
                  color: active ? "#fde68a" : "#e2e8f0",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        {SLIDERS.map(([key, label, min, max, step]) => (
          <label key={key} style={{ display: "block", fontSize: 12.5, marginBottom: 8 }}>
            {label}: {Number(spec[key]).toFixed(key === "sides" ? 0 : 2)}
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={spec[key] as number}
              style={{ width: "100%", marginTop: 2 }}
              onChange={(e) => setSpec({ ...spec, [key]: Number(e.target.value) })}
            />
          </label>
        ))}
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
          <input
            type="checkbox"
            checked={spec.cullInnerBackface}
            onChange={(e) => setSpec({ ...spec, cullInnerBackface: e.target.checked })}
          />
          <span>Cull inboard face (−{Math.round(spec.sides)} tris)</span>
        </label>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<WheelLab />);
