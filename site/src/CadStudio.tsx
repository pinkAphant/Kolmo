import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei/core/OrbitControls.js";
import { Physics, CuboidCollider, RigidBody } from "@pinkaphant/react-three-rapier";
import { KhrCad } from "@khr3/cad/react";
import type { CompiledCadDocument, KhrCadDocument } from "@khr3/cad";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { STARTER_CAR_DOCUMENT } from "../../src/cad/carDocument.ts";

const gltfLoader = new GLTFLoader();

function disposeTree(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry?.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) m?.dispose();
  });
}

function ReferenceGhost({
  scene,
  opacity,
  scale,
  yawDeg,
  yOffset,
}: {
  scene: THREE.Object3D;
  opacity: number;
  scale: number;
  yawDeg: number;
  yOffset: number;
}) {
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: "#67e8f9",
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.FrontSide,
      }),
    [],
  );

  useEffect(() => {
    mat.opacity = opacity;
    mat.needsUpdate = true;
  }, [mat, opacity]);

  useEffect(() => {
    scene.traverse((obj) => {
      obj.raycast = () => {};
      if (obj instanceof THREE.Mesh) {
        obj.material = mat;
        obj.renderOrder = 8;
      }
    });
  }, [scene, mat]);

  useEffect(() => () => mat.dispose(), [mat]);

  if (opacity <= 0) return null;
  return (
    <group position={[0, yOffset, 0]} rotation={[0, THREE.MathUtils.degToRad(yawDeg), 0]} scale={scale}>
      <primitive object={scene} dispose={null} />
    </group>
  );
}

function downloadBlob(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function CadStudio() {
  const [doc, setDoc] = useState<KhrCadDocument>(STARTER_CAR_DOCUMENT);
  const [values, setValues] = useState<Record<string, number>>({});
  const [simulate, setSimulate] = useState(false);
  const [handles, setHandles] = useState(true);
  const [error, setError] = useState<string>("");
  const [ready, setReady] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState(() => JSON.stringify(STARTER_CAR_DOCUMENT, null, 2));
  const [ghostScene, setGhostScene] = useState<THREE.Object3D | null>(null);
  const [ghostName, setGhostName] = useState("");
  const [ghostOpacity, setGhostOpacity] = useState(0.3);
  const [ghostScale, setGhostScale] = useState(1);
  const [ghostYawDeg, setGhostYawDeg] = useState(0);
  const [ghostYOffset, setGhostYOffset] = useState(0);
  const compiledRef = useRef<CompiledCadDocument | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ghostFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (ghostScene) disposeTree(ghostScene);
    };
  }, [ghostScene]);

  const handleImportGhostGlb = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      const gltf = await gltfLoader.parseAsync(buf, "");
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxSpan = Math.max(size.x, size.y, size.z, 1e-4);
      const autoScale = maxSpan > 10 || maxSpan < 0.8 ? 4.2 / maxSpan : 1;
      root.position.set(-center.x, -box.min.y, -center.z);
      const wrapper = new THREE.Group();
      wrapper.add(root);
      setGhostScene((prev) => {
        if (prev) disposeTree(prev);
        return wrapper;
      });
      setGhostName(file.name);
      setGhostScale(Number(autoScale.toFixed(3)));
      setGhostYawDeg(0);
      setGhostYOffset(0);
      setGhostOpacity(0.3);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCompiled = useCallback((compiled: CompiledCadDocument) => {
    compiledRef.current = compiled;
    setReady(true);
    setError("");
  }, []);

  const handleImportJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as KhrCadDocument;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.bodies)) {
        throw new Error("Expected a KhrCadDocument JSON with a `bodies` array.");
      }
      setDoc(parsed);
      setValues({});
      setJsonDraft(JSON.stringify(parsed, null, 2));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const applyJsonDraft = () => {
    try {
      const parsed = JSON.parse(jsonDraft) as KhrCadDocument;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.bodies)) {
        throw new Error("Expected a KhrCadDocument JSON with a `bodies` array.");
      }
      setDoc(parsed);
      setValues({});
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportGlb = async () => {
    const compiled = compiledRef.current;
    if (!compiled) return;
    try {
      const buf = await compiled.toGlb(true);
      downloadBlob(`${doc.name || "asset"}.glb`, buf, "model/gltf-binary");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div
      style={{ display: "flex", width: "100%", height: "100%", background: "#0b0f17", color: "#e2e8f0", overflow: "hidden" }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files?.[0];
        if (!f) return;
        if (/\.glb$/i.test(f.name)) void handleImportGhostGlb(f);
        else if (/\.json$/i.test(f.name)) void handleImportJson(f);
      }}
    >
      <div style={{ position: "relative", flex: 1, minWidth: 0, height: "100%" }}>
        <Canvas shadows camera={{ position: [4.5, 2.8, 5.2], fov: 42 }} gl={{ antialias: true }}>
          <color attach="background" args={["#0b0f17"]} />
          <hemisphereLight args={["#ffffff", "#334155", 1.3]} />
          <directionalLight position={[6, 10, 6]} intensity={2.2} castShadow />
          <directionalLight position={[-6, 4, -5]} intensity={0.9} />
          <gridHelper args={[24, 24, "#334155", "#1e293b"]} />
          <Suspense fallback={null}>
            <Physics gravity={[0, -9.81, 0]}>
              {simulate && (
                <RigidBody type="fixed" position={[0, -0.25, 0]}>
                  <CuboidCollider args={[30, 0.25, 30]} />
                </RigidBody>
              )}
              <KhrCad
                document={doc}
                values={values}
                onChange={(next) => setValues(next)}
                simulate={simulate}
                handles={handles}
                pokeImpulseNs={simulate ? 45 : undefined}
                onCompiled={handleCompiled}
                onDiagnostic={(err) => setError(err.message)}
              />
            </Physics>
          </Suspense>
          {ghostScene && (
            <ReferenceGhost
              scene={ghostScene}
              opacity={ghostOpacity}
              scale={ghostScale}
              yawDeg={ghostYawDeg}
              yOffset={ghostYOffset}
            />
          )}
          <OrbitControls makeDefault />
        </Canvas>

        {!ready && (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none", fontSize: 13, color: "#94a3b8" }}>
            Initializing CAD &amp; Rapier…
          </div>
        )}

        <div style={{ position: "absolute", top: 12, left: 12, right: 12, display: "flex", gap: 6, flexWrap: "wrap", pointerEvents: "none" }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", pointerEvents: "auto" }}>
            <button type="button" onClick={() => setHandles((h) => !h)} style={btn(handles)}>
              {handles ? "Handles: ON" : "Handles: OFF"}
            </button>
            <button type="button" onClick={() => setSimulate((s) => !s)} style={btn(simulate)}>
              {simulate ? "Physics: LIVE (click to poke)" : "Physics: Authoring"}
            </button>
            <button type="button" onClick={() => setValues({})} style={btn(false)}>
              Reset params
            </button>
            <button type="button" onClick={() => ghostFileRef.current?.click()} style={btn(Boolean(ghostScene))}>
              {ghostScene ? `Ref: ${ghostName}` : "Reference GLB"}
            </button>
            <button type="button" onClick={() => fileRef.current?.click()} style={btn(false)}>
              Import JSON
            </button>
            <button type="button" onClick={() => setJsonOpen((o) => !o)} style={btn(jsonOpen)}>
              Schema JSON
            </button>
            <button
              type="button"
              onClick={() => downloadBlob(`${doc.name || "asset"}.khr.json`, JSON.stringify(doc, null, 2), "application/json")}
              style={btn(false)}
            >
              Save JSON
            </button>
            <button type="button" onClick={() => void exportGlb()} style={btn(true)}>
              Export GLB
            </button>
            <button type="button" onClick={() => setSidebarOpen((o) => !o)} style={btn(sidebarOpen)}>
              {sidebarOpen ? "Hide Params" : "Params"}
            </button>
          </div>
          <input
            ref={ghostFileRef}
            type="file"
            accept=".glb,.gltf"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleImportGhostGlb(f);
            }}
          />
          <input
            ref={fileRef}
            type="file"
            accept=".json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleImportJson(f);
            }}
          />
        </div>

        {error && (
          <div style={{ position: "absolute", bottom: 12, left: 12, right: 12, padding: "8px 12px", background: "#7f1d1d", borderRadius: 6, fontSize: 13 }}>
            {error}
          </div>
        )}
      </div>

      {sidebarOpen && <aside style={{ width: "min(320px, 42vw)", flexShrink: 0, borderLeft: "1px solid #1e293b", padding: 14, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontWeight: 700, fontSize: 15 }}>
          {doc.name} <span style={{ color: "#94a3b8", fontWeight: 400 }}>({doc.params?.length ?? 0} params · {doc.bodies.length} bodies)</span>
        </div>

        {ghostScene && !jsonOpen && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 10, background: "#0f172a", border: "1px solid #1e293b", borderRadius: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, fontWeight: 600 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Ghost: {ghostName}</span>
              <button type="button" onClick={() => { setGhostScene(null); setGhostName(""); }} style={btn(false)}>Clear</button>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Opacity</span><span>{Math.round(ghostOpacity * 100)}%</span></div>
              <input type="range" min={0} max={1} step={0.02} value={ghostOpacity} onChange={(e) => setGhostOpacity(e.target.valueAsNumber)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Scale</span><span>{ghostScale.toFixed(2)}×</span></div>
              <input type="range" min={0.1} max={5} step={0.01} value={ghostScale} onChange={(e) => setGhostScale(e.target.valueAsNumber)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Yaw</span><span>{ghostYawDeg}°</span></div>
              <input type="range" min={-180} max={180} step={90} value={ghostYawDeg} onChange={(e) => setGhostYawDeg(e.target.valueAsNumber)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Y Offset</span><span>{ghostYOffset.toFixed(2)} m</span></div>
              <input type="range" min={-1} max={1} step={0.01} value={ghostYOffset} onChange={(e) => setGhostYOffset(e.target.valueAsNumber)} />
            </label>
          </div>
        )}

        {jsonOpen ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1 }}>
            <textarea
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
              style={{ flex: 1, minHeight: 420, background: "#0f172a", color: "#e2e8f0", border: "1px solid #334155", borderRadius: 6, padding: 8, fontFamily: "JetBrains Mono, monospace", fontSize: 11 }}
            />
            <button type="button" onClick={applyJsonDraft} style={btn(true)}>
              Apply Schema
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {(doc.params ?? []).map((p) => {
              const val = values[p.id] ?? p.default;
              const step = p.step ?? (p.unit === "count" ? 1 : 0.01);
              return (
                <label key={p.id} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>{p.label}</span>
                    <span style={{ fontFamily: "JetBrains Mono, monospace", color: "#93c5fd" }}>
                      {Number(val.toFixed(3))} {p.unit}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={p.min}
                    max={p.max}
                    step={step}
                    value={val}
                    onChange={(e) => setValues((prev) => ({ ...prev, [p.id]: e.target.valueAsNumber }))}
                  />
                </label>
              );
            })}
          </div>
        )}
      </aside>}
    </div>
  );
}

function btn(active: boolean): React.CSSProperties {
  return {
    padding: "6px 10px",
    borderRadius: 6,
    border: "1px solid #334155",
    background: active ? "#2563eb" : "#111827",
    color: "#f8fafc",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
  };
}

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(<CadStudio />);
}
