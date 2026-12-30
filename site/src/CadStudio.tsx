import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@pinkaphant/drei/core/OrbitControls.js";
import { Html } from "@pinkaphant/drei/web/Html.js";
import { Physics, CuboidCollider, RigidBody } from "@pinkaphant/react-three-rapier";
import { KhrCad } from "@khr3/r3f";
import type { CompiledCadDocument, KhrCadDocument, ResolvedCadBreakaway } from "@khr3/cad";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { STARTER_CAR_DOCUMENT } from "../../src/cad/carDocument.ts";
import polyglotPresetsRaw from "../../src/cad/polyglotPresets.json";
import c12PresetsRaw from "../../src/cad/c12Presets.json";
import { CAR_YAML_RECIPE, lowerKolmoRecipe, parseKolmoRecipe } from "../../src/cad/kolmoV1.js";

const HF_VAULT_BASE = "https://huggingface.co/datasets/pifreak/cubicwave-clean-glbs/resolve/main";

type PresetEntry = {
  slug: string;
  label: string;
  domain: string;
  document: KhrCadDocument;
};

type HfVaultAsset = {
  dest_relpath?: string;
  relpath?: string;
  path?: string;
  category?: string;
  name?: string;
  id?: string;
  joints?: number;
};

const PRESETS: PresetEntry[] = [
  { slug: "harlequin_car", label: "Harlequin Car (17 handles)", domain: "car", document: STARTER_CAR_DOCUMENT },
  ...(polyglotPresetsRaw as { slug: string; domain: string; format: string; document: KhrCadDocument }[]).map((p) => ({
    slug: p.slug,
    label: `${p.slug.replace(/^\d+_/, "").replaceAll("_", " ")} (${p.domain})`,
    domain: p.domain,
    document: p.document,
  })),
  ...(c12PresetsRaw as { slug: string; domain: string; c12Kind: string; document: KhrCadDocument }[]).map((p) => ({
    slug: `c12_${p.slug}`,
    label: `C12 ${p.slug.replaceAll("_", " ")}`,
    domain: "c12",
    document: p.document,
  })),
];

const gltfLoader = new GLTFLoader();

function disposeTree(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry?.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) m?.dispose();
  });
}

function downloadBlob(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function AutoFrameCamera({
  frameKey,
  compiledRef,
  controlsRef,
}: {
  frameKey: string;
  compiledRef: RefObject<CompiledCadDocument | null>;
  controlsRef: RefObject<ComponentRef<typeof OrbitControls> | null>;
}) {
  const { camera } = useThree();
  useEffect(() => {
    const compiled = compiledRef.current;
    const controls = controlsRef.current;
    if (!compiled || !controls) return;
    compiled.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(compiled.scene);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(0.25, sphere.radius);
    const dist = radius * 2.75;
    camera.position.set(center.x + dist * 0.72, center.y + dist * 0.45, center.z + dist * 0.82);
    controls.target.copy(center);
    controls.update();
  }, [frameKey, camera, compiledRef, controlsRef]);
  return null;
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

type SideTab = "params" | "yaml" | "json" | "vault";

export function CadStudio() {
  const [presetSlug, setPresetSlug] = useState(PRESETS[0]!.slug);
  const [doc, setDoc] = useState<KhrCadDocument>(PRESETS[0]!.document);
  const [values, setValues] = useState<Record<string, number>>({});
  const [simulate, setSimulate] = useState(false);
  const [handles, setHandles] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [error, setError] = useState<string>("");
  const [ready, setReady] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sideTab, setSideTab] = useState<SideTab>("params");
  const [jsonDraft, setJsonDraft] = useState(() => JSON.stringify(PRESETS[0]!.document, null, 2));
  const [yamlDraft, setYamlDraft] = useState(() => CAR_YAML_RECIPE.trim());
  const [landmarks, setLandmarks] = useState<CompiledCadDocument["landmarks"]>([]);
  const [frameKey, setFrameKey] = useState(PRESETS[0]!.slug);
  const [breakLog, setBreakLog] = useState<string[]>([]);

  const [ghostScene, setGhostScene] = useState<THREE.Object3D | null>(null);
  const [ghostName, setGhostName] = useState("");
  const [ghostOpacity, setGhostOpacity] = useState(0.3);
  const [ghostScale, setGhostScale] = useState(1);
  const [ghostYawDeg, setGhostYawDeg] = useState(0);
  const [ghostYOffset, setGhostYOffset] = useState(0);

  const [vaultAssets, setVaultAssets] = useState<HfVaultAsset[]>([]);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultQuery, setVaultQuery] = useState("");
  const [vaultCategory, setVaultCategory] = useState("all");

  const compiledRef = useRef<CompiledCadDocument | null>(null);
  const controlsRef = useRef<ComponentRef<typeof OrbitControls> | null>(null);
  const lastDocNameRef = useRef<string>("");
  const fileRef = useRef<HTMLInputElement>(null);
  const ghostFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (ghostScene) disposeTree(ghostScene);
    };
  }, [ghostScene]);

  const selectPreset = (slug: string) => {
    const entry = PRESETS.find((p) => p.slug === slug);
    if (!entry) return;
    setPresetSlug(slug);
    setDoc(entry.document);
    setValues({});
    setBreakLog([]);
    setJsonDraft(JSON.stringify(entry.document, null, 2));
    setError("");
  };

  const handleCompiled = useCallback((compiled: CompiledCadDocument) => {
    compiledRef.current = compiled;
    setLandmarks(compiled.landmarks);
    if (lastDocNameRef.current !== compiled.document.name) {
      lastDocNameRef.current = compiled.document.name;
      setFrameKey(`${compiled.document.name}:${Date.now()}`);
    }
    setReady(true);
    setError("");
  }, []);

  const handleBreakaway = useCallback((broken: ResolvedCadBreakaway, forceN: number, torqueNm: number) => {
    setBreakLog((prev) => [
      `${broken.childBodyId} detached (${Math.round(forceN)} N / ${Math.round(torqueNm)} N·m)`,
      ...prev.slice(0, 4),
    ]);
  }, []);

  const loadGhostBuffer = async (buf: ArrayBuffer, name: string) => {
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
    setGhostName(name);
    setGhostScale(Number(autoScale.toFixed(3)));
    setGhostYawDeg(0);
    setGhostYOffset(0);
    setGhostOpacity(0.32);
    setError("");
  };

  const handleImportGhostGlb = async (file: File) => {
    try {
      await loadGhostBuffer(await file.arrayBuffer(), file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleImportJsonOrYaml = async (file: File) => {
    try {
      const text = await file.text();
      if (/\.ya?ml$/i.test(file.name)) {
        const compiledDoc = lowerKolmoRecipe(parseKolmoRecipe(text));
        setPresetSlug("custom");
        setDoc(compiledDoc);
        setValues({});
        setBreakLog([]);
        setYamlDraft(text);
        setJsonDraft(JSON.stringify(compiledDoc, null, 2));
        setError("");
        return;
      }
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const compiledDoc =
        parsed && typeof parsed === "object" && "kolmo" in parsed
          ? lowerKolmoRecipe(parsed)
          : (parsed as unknown as KhrCadDocument);
      if (!compiledDoc || typeof compiledDoc !== "object" || !Array.isArray(compiledDoc.bodies)) {
        throw new Error("Expected a KhrCadDocument JSON or kolmo/v1 recipe.");
      }
      setPresetSlug("custom");
      setDoc(compiledDoc);
      setValues({});
      setBreakLog([]);
      setJsonDraft(JSON.stringify(compiledDoc, null, 2));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const applyYamlDraft = () => {
    try {
      const compiledDoc = lowerKolmoRecipe(parseKolmoRecipe(yamlDraft));
      setPresetSlug("custom");
      setDoc(compiledDoc);
      setValues({});
      setBreakLog([]);
      setJsonDraft(JSON.stringify(compiledDoc, null, 2));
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
      setPresetSlug("custom");
      setDoc(parsed);
      setValues({});
      setBreakLog([]);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const openVault = async () => {
    setSidebarOpen(true);
    setSideTab("vault");
    if (vaultAssets.length > 0 || vaultLoading) return;
    setVaultLoading(true);
    try {
      const res = await fetch(`${HF_VAULT_BASE}/manifest.json`);
      if (!res.ok) throw new Error(`HF manifest fetch failed (${res.status})`);
      const data = (await res.json()) as { assets?: HfVaultAsset[] };
      setVaultAssets(Array.isArray(data.assets) ? data.assets : []);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setVaultLoading(false);
    }
  };

  const loadVaultAsset = async (asset: HfVaultAsset) => {
    const rel = asset.dest_relpath ?? asset.relpath ?? asset.path;
    if (!rel) return;
    try {
      const res = await fetch(`${HF_VAULT_BASE}/${rel.replace(/^\/+/, "")}`);
      if (!res.ok) throw new Error(`Failed to fetch ${rel} (${res.status})`);
      await loadGhostBuffer(await res.arrayBuffer(), rel.split("/").pop() ?? rel);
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

  const vaultCategories = useMemo(() => {
    const set = new Set<string>();
    for (const a of vaultAssets) if (a.category) set.add(a.category);
    return ["all", ...Array.from(set).sort()];
  }, [vaultAssets]);

  const filteredVault = useMemo(() => {
    const q = vaultQuery.trim().toLowerCase();
    return vaultAssets
      .filter((a) => {
        if (vaultCategory !== "all" && a.category !== vaultCategory) return false;
        if (!q) return true;
        const label = (a.dest_relpath ?? a.relpath ?? a.name ?? a.id ?? "").toLowerCase();
        return label.includes(q);
      })
      .slice(0, 60);
  }, [vaultAssets, vaultCategory, vaultQuery]);

  return (
    <div
      style={{ display: "flex", width: "100%", height: "100%", background: "#0b0f17", color: "#e2e8f0", overflow: "hidden" }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files?.[0];
        if (!f) return;
        if (/\.glb$/i.test(f.name)) void handleImportGhostGlb(f);
        else if (/\.(json|ya?ml)$/i.test(f.name)) void handleImportJsonOrYaml(f);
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
                pokeImpulseNs={simulate ? 60 : undefined}
                onCompiled={handleCompiled}
                onBreakaway={handleBreakaway}
                onDiagnostic={(err) => setError(err.message)}
              />
            </Physics>
          </Suspense>

          {handles && showLabels && landmarks.map((lm) => (
            <Html
              key={`lbl-${lm.id}`}
              position={[lm.worldPosition[0], lm.worldPosition[1] + 0.12, lm.worldPosition[2]]}
              center
              zIndexRange={[10, 0]}
              style={{ pointerEvents: "none", userSelect: "none" }}
            >
              <div
                style={{
                  background: "rgba(15, 23, 42, 0.92)",
                  border: "1px solid rgba(56, 189, 248, 0.75)",
                  color: "#f0f9ff",
                  fontSize: 12,
                  lineHeight: "16px",
                  fontWeight: 600,
                  padding: "3px 8px",
                  borderRadius: 5,
                  whiteSpace: "nowrap",
                  boxShadow: "0 2px 8px rgba(0, 0, 0, 0.65)",
                  fontFamily: "Plus Jakarta Sans, system-ui, sans-serif",
                }}
              >
                {doc.params?.find((p) => p.id === lm.id)?.label ?? lm.id} · {Number(lm.value.toFixed(2))} {lm.descriptor.unit}
              </div>
            </Html>
          ))}

          {ghostScene && (
            <ReferenceGhost
              scene={ghostScene}
              opacity={ghostOpacity}
              scale={ghostScale}
              yawDeg={ghostYawDeg}
              yOffset={ghostYOffset}
            />
          )}
          <AutoFrameCamera frameKey={frameKey} compiledRef={compiledRef} controlsRef={controlsRef} />
          <OrbitControls ref={controlsRef} makeDefault />
        </Canvas>

        {!ready && (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none", fontSize: 13, color: "#94a3b8" }}>
            Initializing CAD &amp; Rapier…
          </div>
        )}

        <div style={{ position: "absolute", top: 12, left: 12, right: 12, display: "flex", gap: 6, flexWrap: "wrap", pointerEvents: "none" }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", pointerEvents: "auto", alignItems: "center" }}>
            <select
              aria-label="CAD Preset"
              value={presetSlug}
              onChange={(e) => selectPreset(e.target.value)}
              style={{
                padding: "5px 8px",
                borderRadius: 6,
                border: "1px solid #334155",
                background: "#111827",
                color: "#f8fafc",
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              {PRESETS.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.label}
                </option>
              ))}
              {presetSlug === "custom" && <option value="custom">Custom: {doc.name}</option>}
            </select>
            <button type="button" onClick={() => setHandles((h) => !h)} style={btn(handles)}>
              Handles
            </button>
            {handles && (
              <button type="button" onClick={() => setShowLabels((l) => !l)} style={btn(showLabels)}>
                Labels
              </button>
            )}
            <button type="button" onClick={() => { setSimulate((s) => !s); setBreakLog([]); }} style={btn(simulate)}>
              {simulate ? "LIVE (poke)" : "Physics"}
            </button>
            <button type="button" onClick={() => setValues({})} style={btn(false)}>
              Reset
            </button>
            <button type="button" onClick={() => ghostFileRef.current?.click()} style={btn(Boolean(ghostScene))}>
              {ghostScene ? `Ref: ${ghostName}` : "Ref GLB"}
            </button>
            <button type="button" onClick={() => void openVault()} style={btn(sideTab === "vault" && sidebarOpen)}>
              HF Vault
            </button>
            <button type="button" onClick={() => fileRef.current?.click()} style={btn(false)}>
              Import
            </button>
            <button type="button" onClick={() => { setSidebarOpen(true); setSideTab(sideTab === "yaml" ? "params" : "yaml"); }} style={btn(sideTab === "yaml" && sidebarOpen)}>
              YAML
            </button>
            <button type="button" onClick={() => { setSidebarOpen(true); setSideTab(sideTab === "json" ? "params" : "json"); }} style={btn(sideTab === "json" && sidebarOpen)}>
              JSON
            </button>
            <button
              type="button"
              onClick={() => downloadBlob(`${doc.name || "asset"}.khr.json`, JSON.stringify(doc, null, 2), "application/json")}
              style={btn(false)}
            >
              Save
            </button>
            <button type="button" onClick={() => void exportGlb()} style={btn(true)}>
              Export GLB
            </button>
            <button type="button" onClick={() => setSidebarOpen((o) => !o)} style={btn(sidebarOpen)}>
              Panel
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
            accept=".json,.yaml,.yml"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleImportJsonOrYaml(f);
            }}
          />
        </div>

        {breakLog.length > 0 && (
          <div style={{ position: "absolute", bottom: error ? 52 : 12, left: 12, display: "flex", flexDirection: "column", gap: 4, pointerEvents: "none" }}>
            {breakLog.map((msg, i) => (
              <div key={i} style={{ padding: "4px 8px", background: "rgba(180, 83, 9, 0.9)", color: "#fef3c7", borderRadius: 5, fontSize: 11, fontFamily: "JetBrains Mono, monospace" }}>
                BREAKAWAY: {msg}
              </div>
            ))}
          </div>
        )}

        {error && (
          <div style={{ position: "absolute", bottom: 12, left: 12, right: 12, padding: "8px 12px", background: "#7f1d1d", borderRadius: 6, fontSize: 13 }}>
            {error}
          </div>
        )}
      </div>

      {sidebarOpen && (
        <aside style={{ width: "min(340px, 42vw)", flexShrink: 0, borderLeft: "1px solid #1e293b", padding: 14, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>
            {doc.name} <span style={{ color: "#94a3b8", fontWeight: 400 }}>({doc.params?.length ?? 0} params · {doc.bodies.length} bodies)</span>
          </div>

          {ghostScene && sideTab === "params" && (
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

          {sideTab === "yaml" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1 }}>
              <div style={{ fontSize: 11, color: "#94a3b8" }}>kolmo/v1 YAML → KhrCadDocument (live compile)</div>
              <textarea
                value={yamlDraft}
                onChange={(e) => setYamlDraft(e.target.value)}
                style={{ flex: 1, minHeight: 420, background: "#0f172a", color: "#e2e8f0", border: "1px solid #334155", borderRadius: 6, padding: 8, fontFamily: "JetBrains Mono, monospace", fontSize: 11 }}
              />
              <button type="button" onClick={applyYamlDraft} style={btn(true)}>
                Compile YAML
              </button>
            </div>
          ) : sideTab === "json" ? (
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
          ) : sideTab === "vault" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1 }}>
              <div style={{ fontSize: 11, color: "#94a3b8" }}>
                HF `pifreak/cubicwave-clean-glbs` ({vaultAssets.length.toLocaleString()} KHR GLBs)
              </div>
              <input
                type="text"
                placeholder="Filter by name…"
                value={vaultQuery}
                onChange={(e) => setVaultQuery(e.target.value)}
                style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid #334155", background: "#0f172a", color: "#f8fafc", fontSize: 12 }}
              />
              <select
                value={vaultCategory}
                onChange={(e) => setVaultCategory(e.target.value)}
                style={{ padding: "5px 8px", borderRadius: 6, border: "1px solid #334155", background: "#0f172a", color: "#f8fafc", fontSize: 11 }}
              >
                {vaultCategories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              {vaultLoading ? (
                <div style={{ fontSize: 12, color: "#94a3b8" }}>Loading Hugging Face manifest…</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, overflowY: "auto" }}>
                  {filteredVault.map((a, idx) => {
                    const rel = a.dest_relpath ?? a.relpath ?? a.path ?? `asset_${idx}`;
                    return (
                      <button
                        key={rel}
                        type="button"
                        onClick={() => void loadVaultAsset(a)}
                        style={{
                          textAlign: "left",
                          padding: "6px 8px",
                          borderRadius: 5,
                          border: "1px solid #1e293b",
                          background: "#0f172a",
                          color: "#e2e8f0",
                          fontSize: 11,
                          cursor: "pointer",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={rel}
                      >
                        {rel.split("/").pop()} {a.joints ? `(${a.joints}j)` : ""}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {(doc.params ?? []).length === 0 ? (
                <div style={{ fontSize: 12, color: "#94a3b8" }}>
                  No numeric `params` declared on this schema. Click <strong>YAML</strong> or <strong>JSON</strong> to add parametric handles or inspect its {doc.bodies.length} bodies.
                </div>
              ) : (
                (doc.params ?? []).map((p) => {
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
                })
              )}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

function btn(active: boolean): React.CSSProperties {
  return {
    padding: "5px 8px",
    borderRadius: 6,
    border: "1px solid #334155",
    background: active ? "#2563eb" : "#111827",
    color: "#f8fafc",
    fontSize: 11,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(<CadStudio />);
}
