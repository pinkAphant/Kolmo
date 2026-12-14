import { useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import {
  buildWheelPuckGroup,
  DEFAULT_WHEEL_PUCK,
  WHEEL_LIBRARY_PRESETS,
  type WheelPresetId,
  type WheelPuckSpec,
} from "../../src/cad/wheelMaker.ts";

function Tire({ spec, x, side }: { spec: WheelPuckSpec; x: number; side: 1 | -1 }) {
  const group = useMemo(
    () => buildWheelPuckGroup(spec, side, side > 0 ? "Tire_L" : "Tire_R"),
    [spec, side],
  );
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
    <div style={{ position: "fixed", inset: 0, background: "#1d1f24", color: "#eee", fontFamily: "system-ui" }}>
      <Canvas camera={{ position: [2.2, 1.2, 2.2], fov: 40 }} shadows>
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
      <div style={{ position: "absolute", top: 12, left: 12, background: "#0008", padding: 12, borderRadius: 8, width: 248 }}>
        <b>Wheel Lab</b>
        <div style={{ margin: "6px 0 10px", fontSize: 13 }}>{tris} tris per tire · {tris * 4} for four</div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 8 }}>
          {WHEEL_LIBRARY_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setSpec({ ...spec, preset: p.id as WheelPresetId })}
            >
              {p.label}
            </button>
          ))}
        </div>
        {SLIDERS.map(([key, label, min, max, step]) => (
          <label key={key} style={{ display: "block", fontSize: 13, marginBottom: 6 }}>
            {label}: {Number(spec[key]).toFixed(key === "sides" ? 0 : 2)}
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={spec[key] as number}
              style={{ width: "100%" }}
              onChange={(e) => setSpec({ ...spec, [key]: Number(e.target.value) })}
            />
          </label>
        ))}
        <label style={{ fontSize: 13 }}>
          <input
            type="checkbox"
            checked={spec.cullInnerBackface}
            onChange={(e) => setSpec({ ...spec, cullInnerBackface: e.target.checked })}
          />{" "}
          Cull inboard face (−{Math.round(spec.sides)} tris)
        </label>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<WheelLab />);
