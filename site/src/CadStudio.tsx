import { DrawingBrowser } from "./DrawingBrowser.tsx";
import {editStep, snapEdits} from "./cadEdits.ts";
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ComponentRef, type RefObject } from "react";
import { useThree } from "@react-three/fiber";
import { OrbitControls } from "@pinkaphant/drei/core/OrbitControls.js";
import { PerspectiveCamera } from "@pinkaphant/drei/core/PerspectiveCamera.js";
import { Html } from "@pinkaphant/drei/web/Html.js";
import { KhrCad } from "@khr3/r3f";
import { applyCadRecipeParams } from "@khr3/cad/declarative";
import { convertCadValue, resolveCadParams, type CompiledCadDocument, type KhrCadDocument } from "@khr3/cad";
import {
  Box,
  Download,
  FileCode2,
  FileJson,
  Layers,
  Move3d,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Upload,
  Pause,
  Play,
} from "lucide-react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { useLineup } from "./useLineup.ts";
import { AssetLineup } from "./AssetLineup.tsx";
import { type Entry } from "./carLineup.ts";
import { type Session } from "./lineupStorage.ts";
import { cadSourceInfo, exportAssetRevision } from "../../src/assetRecipe.ts";
import {
  CAR_YAML_RECIPE, lowerKolmoRecipe, parseKolmoRecipe,
  DEFAULT_CAD_ARCHETYPES,
  STARTER_DECLARATIVE_SCHEMAS,
  listSchemaArchetypes,
  lowerWithSchema,
  parseCadData,
} from "../../src/cad/schemaAgnostic.ts";
import { ARCHETYPE_CATALOG } from "../../src/archetypes.ts";
import { workshopRecipe, type WorkshopDocument } from "../../src/workstation.ts";
import { Stage, setPlaying, usePlaying } from "./stage.tsx";
import { WorldEditor } from "./WorldEditor.tsx";
import "./workshop.css";

const LocalWorkshop = lazy(() => import("./WorkshopStation.tsx").then(m => ({ default: m.LocalWorkshop })));
const assemblies = ARCHETYPE_CATALOG.filter(entry => entry.kind === "workshop");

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

// A catalog document is drawn the first time a preset reads it.
const PRESETS: PresetEntry[] = ARCHETYPE_CATALOG.filter(entry => entry.kind === "cad").filter(entry=>entry.slug!=="parametric_car").map((entry) =>
  Object.defineProperty({
    slug: entry.slug,
    label: entry.slug.startsWith("c12_") ? `C12 ${entry.slug.slice(4).replaceAll("_", " ")}`
      : `${entry.slug.includes("/") ? entry.label : entry.slug.replace(/^\d+_/, "").replaceAll("_", " ")} (${entry.domain})`,
    domain: entry.domain,
  } as PresetEntry, "document", { enumerable: true, get: () => entry.document }));

const gltfLoader = new GLTFLoader();

function detectFormatLabel(text: string, emptyLabel: string): string {
  const t = text.trim();
  if (!t) return emptyLabel;
  return t.startsWith("{") ? "JSON" : "YAML";
}

function makeStarterRecipeForArchetype(slug: string): string {
  const entry = DEFAULT_CAD_ARCHETYPES.find((a) => a.slug === slug) ?? DEFAULT_CAD_ARCHETYPES[0]!;
  const lines = [`archetype: ${entry.slug}`];
  for (const p of (entry.document.params ?? []).slice(0, 3)) {
    lines.push(`${p.id}: ${p.default}`);
  }
  lines.push(`paint: "#ff2d95"`);
  return lines.join("\n");
}

function replaceRecipeArchetype(recipeText: string, nextArchetype: string): string {
  const trimmed = recipeText.trim();
  if (!trimmed) return `archetype: ${nextArchetype}`;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      parsed.archetype = nextArchetype;
      return JSON.stringify(parsed, null, 2);
    } catch {
      return recipeText;
    }
  }
  if (/^\s*archetype\s*:/m.test(recipeText)) {
    return recipeText.replace(/^(\s*archetype\s*:).*$/m, `$1 ${nextArchetype}`);
  }
  return `archetype: ${nextArchetype}\n${recipeText}`;
}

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

function StudioOrbitRig({
  frameKey,
  compiledRef,
  controlsRef,
}: {
  frameKey: string;
  compiledRef: RefObject<CompiledCadDocument | null>;
  controlsRef: RefObject<ComponentRef<typeof OrbitControls> | null>;
}) {
  const { camera, renderer } = useThree();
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

  // Bind strictly to renderer.domElement so sibling Html labels/handles never fight OrbitControls.
  return <OrbitControls ref={controlsRef} makeDefault domElement={renderer.domElement} enableDamping={false} />;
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
        color: "#69d8ff",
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

type SideTab = "params" | "schema" | "yaml" | "json" | "vault";

const DEFAULT_KIT = STARTER_DECLARATIVE_SCHEMAS[1] ?? STARTER_DECLARATIVE_SCHEMAS[0]!;

type View = "lineup" | "cad" | "world";
const VIEWS: readonly (readonly [View, string])[] = [["lineup", "Workstation"], ["cad", "CAD"], ["world", "World"]];

/** The same three views in every header. An assembly opens in the Workshop and returns with its own button. */
function ViewNav({ view, go }: { view: View; go: (view: View) => void }) {
  return <nav className="views" aria-label="Views">{VIEWS.map(([id, label]) =>
    <button key={id} type="button" aria-pressed={view === id} onClick={() => { if (id !== view) go(id); }}>{label}</button>)}</nav>;
}

/** Kolmo: the Workstation lineup, the CAD editor, the Workshop and the world editor, in one page on one Canvas. */
export function CadStudio({initial}:{initial?:Session}) {
  const [assembly, setAssembly] = useState<WorkshopDocument>();
  const drafts = useRef(new Map<string, WorkshopDocument>());
  const line=useLineup(initial);
  const [world,setWorld]=useState(false);
  const [editing,setEditing]=useState("");
  const active=line.items.find(row=>row.id===editing);
  const saveDraft = useCallback((doc: WorkshopDocument, history:Entry["history"]) => {
    if (editing) line.update(editing,{revision:{kind:"workshop",document:doc},history});
    else drafts.current.set(doc.key,doc);
  }, [editing,line.update]);
  const [presetSlug, setPresetSlug] = useState(PRESETS[0]!.slug);
  const [doc, setDoc] = useState<KhrCadDocument>(PRESETS[0]!.document);
  const [values, setValues] = useState<Record<string, number>>({});
  const resolved = useMemo(() => {
    try { return resolveCadParams(doc, values); }
    catch { return values; } // KhrCad reports invalid documents via onDiagnostic.
  }, [doc, values]);
  const editParams = (patch: Record<string, number>) => {
    try {
      if (doc.params?.some(p => p.expression !== undefined && Object.hasOwn(patch, p.id))) {
        throw Error("Change the expression or its inputs to edit this derived dimension.");
      }
      const next = { ...values, ...snapEdits(doc, patch) };
      resolveCadParams(doc, next);
      setValues(next);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const [handles, setHandles] = useState(false);
  const playing = usePlaying();
  // The world stops when the studio closes, so another view never opens on a running simulation.
  useEffect(() => () => setPlaying(false), []);
  const [showLabels, setShowLabels] = useState(false);
  const [error, setError] = useState<string>("");
  const [ready, setReady] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sideTab, setSideTab] = useState<SideTab>("params");
  const [jsonDraft, setJsonDraft] = useState(() => JSON.stringify(PRESETS[0]!.document, null, 2));
  const [yamlDraft, setYamlDraft] = useState(() => CAR_YAML_RECIPE.trim());
  const [landmarks, setLandmarks] = useState<CompiledCadDocument["landmarks"]>([]);
  const [frameKey, setFrameKey] = useState(PRESETS[0]!.slug);

  // Declarative Schema + Recipe mode state
  const [kitId, setKitId] = useState<string>(DEFAULT_KIT.id);
  const [schemaDraft, setSchemaDraft] = useState<string>(DEFAULT_KIT.schema);
  const [recipeDraft, setRecipeDraft] = useState<string>(DEFAULT_KIT.recipe);
  const [liveSchemaCompile, setLiveSchemaCompile] = useState<boolean>(true);
  const [activeSchemaInfo, setActiveSchemaInfo] = useState<{ schema: string; archetype?: string; schemaText?: string; recipeText?: string }>({
    schema: "kolmo/v1",
    archetype: PRESETS[0]!.slug,
  });
  const [schemaError, setSchemaError] = useState<string>("");
  const [seedArchetypeSlug, setSeedArchetypeSlug] = useState<string>("01_fastback_coupe_car");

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
  const schemaFileRef = useRef<HTMLInputElement>(null);
  const recipeFileRef = useRef<HTMLInputElement>(null);
  const ghostFileRef = useRef<HTMLInputElement>(null);
  const schemaLiveMountedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (ghostScene) disposeTree(ghostScene);
    };
  }, [ghostScene]);

  function applySchemaAndRecipe(nextSchema: string, nextRecipe: string, fallbackArchetype?: string) {
    try {
      if (!nextSchema.trim() && nextRecipe.trim()) {
        const input = parseCadData(nextRecipe);
        if (assemblies.some(entry => entry.key === input.archetype)) {
          setAssembly(workshopRecipe(input));
          setSchemaError("");
          return;
        }
      }
      const lowered = lowerWithSchema({
        schema: nextSchema.trim() ? nextSchema : undefined,
        recipe: nextRecipe.trim() ? nextRecipe : undefined,
        archetype: fallbackArchetype,
      });
      let next = lowered.document;
      // A source edit should only replace dimensions whose authored inputs changed.
      if (activeSchemaInfo.schemaText && nextSchema.trim() && next.params &&
          activeSchemaInfo.schema === lowered.schema && activeSchemaInfo.archetype === lowered.archetype) {
        const before = lowerWithSchema({schema: activeSchemaInfo.schemaText,
          recipe: activeSchemaInfo.recipeText || undefined, archetype: activeSchemaInfo.archetype}).document;
        const current = drawing().document;
        const retained = next.params.flatMap(p => {
          const original = before.params?.find(o => o.id === p.id);
          const edited = current.params?.find(o => o.id === p.id);
          if (!original || !edited || original.unit !== p.unit || edited.unit !== p.unit) return [];
          const input = original.expression ?? original.default;
          if (JSON.stringify(input) !== JSON.stringify(p.expression ?? p.default) ||
              JSON.stringify(input) === JSON.stringify(edited.expression ?? edited.default)) return [];
          return [[p.id, edited.expression ?? edited.default]];
        });
        next = {...next, params: applyCadRecipeParams(next.params, Object.fromEntries(retained), next.units)};
      }
      setPresetSlug("schema");
      setDoc(next);
      setValues({});
      setJsonDraft(JSON.stringify(next, null, 2));
      setActiveSchemaInfo({ schema: lowered.schema, archetype: lowered.archetype,
        ...(nextSchema.trim() && {schemaText: nextSchema, recipeText: nextRecipe}) });
      setSchemaError("");
      setError("");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSchemaError(msg);
    }
  }

  const applyLiveDraft = useEffectEvent(() => applySchemaAndRecipe(schemaDraft, recipeDraft, seedArchetypeSlug));
  useEffect(() => {
    if (sideTab !== "schema" || !sidebarOpen || !liveSchemaCompile) {
      schemaLiveMountedRef.current = false;
      return;
    }
    if (!schemaLiveMountedRef.current) {
      schemaLiveMountedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => applyLiveDraft(), 220);
    return () => window.clearTimeout(timer);
  }, [schemaDraft, recipeDraft, liveSchemaCompile, sideTab, sidebarOpen, seedArchetypeSlug]);

  const customSchemaArchetypes = useMemo(() => {
    if (!schemaDraft.trim()) return [];
    try {
      return listSchemaArchetypes(schemaDraft);
    } catch {
      return [];
    }
  }, [schemaDraft]);

  const selectPreset = (slug: string) => {
    retainDrawing();
    if (assemblies.some(entry => entry.key === slug)) {
      setAssembly(drafts.current.get(slug) ?? workshopRecipe({ archetype: slug }));
      return;
    }
    const entry = PRESETS.find((p) => p.slug === slug);
    if (!entry) return;
    setPresetSlug(slug);
    setDoc(entry.document);
    setValues({});
    setJsonDraft(JSON.stringify(entry.document, null, 2));
    setActiveSchemaInfo({ schema: "kolmo/v1", archetype: slug });
    setSchemaError("");
    setError("");
  };

  const selectStarterKit = (id: string) => {
    const kit = STARTER_DECLARATIVE_SCHEMAS.find((k) => k.id === id);
    if (!kit) return;
    setKitId(kit.id);
    setSchemaDraft(kit.schema);
    setRecipeDraft(kit.recipe);
    applySchemaAndRecipe(kit.schema, kit.recipe);
  };

  const seedFromDefaultArchetype = (slug: string) => {
    setSeedArchetypeSlug(slug);
    const nextRecipe = makeStarterRecipeForArchetype(slug);
    setKitId("custom");
    setSchemaDraft("");
    setRecipeDraft(nextRecipe);
    applySchemaAndRecipe("", nextRecipe, slug);
  };

  const openSchemaTab = () => {
    if (sidebarOpen && sideTab === "schema") {
      setSideTab("params");
      return;
    }
    setSidebarOpen(true);
    setSideTab("schema");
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


  const loadGhostBuffer = async (buf: ArrayBuffer, name: string) => {
    const gltf = await gltfLoader.parseAsync(buf, "");
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    root.position.set(-center.x, -box.min.y, -center.z);
    const wrapper = new THREE.Group();
    wrapper.add(root);
    setGhostScene((prev) => {
      if (prev) disposeTree(prev);
      return wrapper;
    });
    setGhostName(name);
    setGhostScale(1);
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

  function editEntry(row:Entry) {
    const source=row.revision;
    if (!source) return;
    setEditing(row.id);
    setWorld(false);
    line.show(false);
    setSideTab("params");
    setError("");
    setSchemaError("");
    if (source.kind==="workshop") { setAssembly(source.document); return; }
    setPresetSlug("custom");
    setDoc(source.document);
    setValues({});
    setFrameKey(row.id);
    setJsonDraft(JSON.stringify(source.document,null,2));
    setActiveSchemaInfo(cadSourceInfo(source) ?? {schema:source.schema, archetype:source.archetype});
    setSidebarOpen(true);
    if (source.schemaText) {
      setPresetSlug("schema");
      setSchemaDraft(source.schemaText);
      setRecipeDraft("recipeText" in source ? source.recipeText ?? "" : "");
      setSeedArchetypeSlug(source.archetype ?? "");
      setKitId("custom");
      schemaLiveMountedRef.current=false;
      setSideTab("schema");
    }
  }
  function drawing() {
    return {kind:"cad" as const,...activeSchemaInfo,
      document:{...doc,params:doc.params && applyCadRecipeParams(doc.params,values,doc.units)}};
  }
  function retainDrawing() {
    if (editing && active?.revision?.kind==="cad") line.edit(editing,drawing(),"Edit");
    setEditing("");
  }
  function importFiles(files:File[]) {
    if (!files.length) return;
    retainDrawing();
    void line.ingest(files,async row=>{
      if (row.glb && !row.revision) line.show(true);
      else editEntry(row);
    });
  }

  const handleLoadSchemaFile = async (file: File) => {
    try {
      const text = await file.text();
      setKitId("custom");
      setSchemaDraft(text);
      setRecipeDraft("");
      setSeedArchetypeSlug("");
      applySchemaAndRecipe(text, "");
    } catch (e) {
      setSchemaError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleLoadRecipeFile = async (file: File) => {
    try {
      const text = await file.text();
      setKitId("custom");
      setRecipeDraft(text);
      applySchemaAndRecipe(schemaDraft, text, seedArchetypeSlug);
    } catch (e) {
      setSchemaError(e instanceof Error ? e.message : String(e));
    }
  };

  const applyYamlDraft = () => {
    try {
      const compiledDoc = lowerKolmoRecipe(parseKolmoRecipe(yamlDraft));
      setPresetSlug("custom");
      setDoc(compiledDoc);
      setValues({});
      setActiveSchemaInfo({ schema: "kolmo/v1" });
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
      setActiveSchemaInfo({ schema: "khr3/cad" });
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
      const buf = (await exportAssetRevision(drawing())).slice().buffer;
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

  const jointCount = useMemo(() => doc.bodies.filter((b) => Boolean(b.joint)).length, [doc]);

  const closeAssembly = () => {setAssembly(undefined);if(editing){line.commit(editing,"Edit");line.show(true);}setEditing("");};
  const go = (next: View) => {
    if (assembly) closeAssembly(); else retainDrawing();
    setWorld(next === "world");
    line.show(next === "lineup");
  };
  const nav = <ViewNav view={world ? "world" : line.visible ? "lineup" : "cad"} go={go} />;
  if (world) return <WorldEditor nav={nav}/>;
  if (line.visible) return <AssetLineup line={line} edit={editEntry} nav={nav}/>;
  if (assembly) return (
    <Suspense fallback={<div className="kolmo-modal-overlay">Opening assembly…</div>}>
      <LocalWorkshop viewFrom={editing ? line.viewFrom() : undefined} document={assembly} onDraft={saveDraft} initialHistory={active?.history}
        onReference={line.attach} returnLabel={editing?"Workstation":"CAD"} onClose={closeAssembly} />
    </Suspense>
  );

  return (
    <div
      className="cad"
      style={{
        gridTemplateColumns: sidebarOpen
          ? `minmax(0, 1fr) ${sideTab === "schema" ? "min(440px, 46vw)" : "328px"}`
          : "minmax(0, 1fr)",
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        importFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <header>
        {nav}
        <DrawingBrowser onPick={selectPreset} />
        <select aria-label="CAD Preset" value={presetSlug} onChange={(e) => selectPreset(e.target.value)}>
          {PRESETS.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.label}
            </option>
          ))}
          {Array.from(new Set(assemblies.map(entry => entry.group)), group => (
            <optgroup key={group} label={group}>
              {assemblies.filter(entry => entry.group === group).map(entry => <option key={entry.key} value={entry.key}>{entry.id.replaceAll("-", " ")}</option>)}
            </optgroup>
          ))}
          {presetSlug === "schema" && (
            <option value="schema">
              Schema: {activeSchemaInfo.schema}{activeSchemaInfo.archetype ? ` / ${activeSchemaInfo.archetype}` : ""}
            </option>
          )}
          {presetSlug === "custom" && <option value="custom">Custom: {doc.name}</option>}
        </select>

        <button type="button" className={playing ? "primary" : undefined} onClick={() => setPlaying(!playing)}>
          {playing ? <Pause /> : <Play />} {playing ? "Pause" : "Play"}
        </button>
        <button type="button" className={handles ? "primary" : undefined} onClick={() => setHandles((h) => !h)}>
          <Move3d /> Handles
        </button>
        {handles && (
          <button type="button" className={showLabels ? "primary" : undefined} onClick={() => setShowLabels((l) => !l)}>
            <Tag /> Labels
          </button>
        )}
        <button type="button" onClick={() => setValues({})} title="Reset parameter sliders">
          <RotateCcw /> Reset
        </button>
        <button type="button" className={ghostScene ? "primary" : undefined} onClick={() => ghostFileRef.current?.click()}>
          <Layers /> {ghostScene ? ghostName : "Ref GLB"}
        </button>
        <button type="button" className={sideTab === "vault" && sidebarOpen ? "primary" : undefined} onClick={() => void openVault()}>
          <Box /> Vault
        </button>
        <button type="button" onClick={() => fileRef.current?.click()}>
          <Upload /> Import
        </button>
        <button type="button" className={sideTab === "schema" && sidebarOpen ? "primary" : undefined} onClick={openSchemaTab}>
          <Sparkles /> Schema + Recipe
        </button>
        <button
          type="button"
          className={sideTab === "yaml" && sidebarOpen ? "primary" : undefined}
          onClick={() => {
            setSidebarOpen(true);
            setSideTab(sideTab === "yaml" ? "params" : "yaml");
          }}
        >
          <FileCode2 /> YAML
        </button>
        <button
          type="button"
          className={sideTab === "json" && sidebarOpen ? "primary" : undefined}
          onClick={() => {
            setSidebarOpen(true);
            setSideTab(sideTab === "json" ? "params" : "json");
          }}
        >
          <FileJson /> JSON
        </button>
        <span className="cad-spacer" />
        <button
          type="button"
          onClick={() => downloadBlob(`${doc.name || "asset"}.khr.json`, JSON.stringify({ ...doc, params: doc.params && applyCadRecipeParams(doc.params, values, doc.units) }, null, 2), "application/json")}
        >
          <Save /> Save
        </button>
        <button type="button" className="primary" onClick={() => void exportGlb()}>
          <Download /> Export GLB
        </button>
        <button type="button" className={sidebarOpen ? "primary" : undefined} onClick={() => setSidebarOpen((o) => !o)}>
          <SlidersHorizontal /> Panel
        </button>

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
          multiple
          type="file"
          accept=".json,.yaml,.yml,.glb"
          hidden
          onChange={(e) => {
            importFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <input
          ref={schemaFileRef}
          type="file"
          accept=".json,.yaml,.yml"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void handleLoadSchemaFile(f);
          }}
        />
        <input
          ref={recipeFileRef}
          type="file"
          accept=".json,.yaml,.yml"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void handleLoadRecipeFile(f);
          }}
        />
      </header>

      <main>
        <Stage>
          <PerspectiveCamera makeDefault position={[4.5, 2.8, 5.2]} fov={42} />
          <hemisphereLight args={["#ffffff", "#becad3", 1.55]} />
          <directionalLight position={[5, 8, 3]} intensity={2.2} castShadow />
          <directionalLight position={[-4, 3, -5]} intensity={1.1} />
          <gridHelper args={[24, 24, "#304038", "#1c2923"]} />
          <Suspense fallback={null}>
            <KhrCad
              document={doc}
              values={values}
              onChange={(_, patch) => editParams(patch)}
              simulate={playing}
              handles={handles}
              onCompiled={handleCompiled}
              onDiagnostic={(err) => setError(err.message)}
            />
          </Suspense>

          {handles && showLabels && landmarks.map((lm) => (
            <Html
              key={`lbl-${lm.id}`}
              position={[lm.worldPosition[0], lm.worldPosition[1] + 0.12, lm.worldPosition[2]]}
              center
              zIndexRange={[10, 0]}
              style={{ pointerEvents: "none", userSelect: "none" }}
            >
              <div className="cad-selection" style={{ position: "static", transform: "none" }}>
                <strong>{doc.params?.find((p) => p.id === lm.id)?.label ?? lm.id}</strong>
                {Number(lm.value.toFixed(2))} {lm.descriptor.unit}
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
          <StudioOrbitRig frameKey={frameKey} compiledRef={compiledRef} controlsRef={controlsRef} />
        </Stage>

        {!ready && (
          <div className="cad-selection" style={{ top: "50%", transform: "translate(-50%, -50%)" }}>
            Initializing CAD &amp; Rapier…
          </div>
        )}

        <footer>
          <div className="cad-counts">
            <span>{doc.name}</span>
            <span>{activeSchemaInfo.schema}{activeSchemaInfo.archetype ? ` / ${activeSchemaInfo.archetype}` : ""}</span>
            <span>{doc.params?.length ?? 0} params · {doc.bodies.length} bodies</span>
            <span>{jointCount} joints</span>
          </div>
        </footer>
      </main>

      {error && <div role="status">{error}</div>}

      {sidebarOpen && (
        <aside>
          <section>
            <h2>{doc.name}</h2>
            <div className="cad-views" style={{ gridTemplateColumns: "repeat(5, 1fr)" }}>
              {([
                ["params", "Params"],
                ["schema", "Schema"],
                ["yaml", "YAML"],
                ["json", "JSON"],
                ["vault", "Vault"],
              ] as const).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={sideTab === tab}
                  onClick={() => (tab === "vault" ? void openVault() : setSideTab(tab))}
                >
                  {label}
                </button>
              ))}
            </div>
          </section>

          {ghostScene && sideTab === "params" && (
            <section>
              <div className="cad-row" style={{ justifyContent: "space-between" }}>
                <h2>Reference Ghost</h2>
                <button type="button" onClick={() => { setGhostScene(null); setGhostName(""); }}>Clear</button>
              </div>
              <p className="cad-source-name">{ghostName}</p>
              <label className="cad-range">
                <span>Opacity</span>
                <output>{Math.round(ghostOpacity * 100)}%</output>
                <input type="range" min={0} max={1} step={0.02} value={ghostOpacity} onChange={(e) => setGhostOpacity(e.target.valueAsNumber)} />
              </label>
              <label className="cad-range">
                <span>Scale</span>
                <output>{ghostScale.toFixed(2)}×</output>
                <input type="range" min={0.1} max={5} step={0.01} value={ghostScale} onChange={(e) => setGhostScale(e.target.valueAsNumber)} />
              </label>
              <label className="cad-range">
                <span>Yaw</span>
                <output>{ghostYawDeg}°</output>
                <input type="range" min={-180} max={180} step={90} value={ghostYawDeg} onChange={(e) => setGhostYawDeg(e.target.valueAsNumber)} />
              </label>
              <label className="cad-range">
                <span>Y Offset</span>
                <output>{ghostYOffset.toFixed(2)} m</output>
                <input type="range" min={-1} max={1} step={0.01} value={ghostYOffset} onChange={(e) => setGhostYOffset(e.target.valueAsNumber)} />
              </label>
            </section>
          )}

          {sideTab === "schema" ? (
            <>
              <section>
                <div className="cad-row" style={{ justifyContent: "space-between" }}>
                  <h2>Schema + Recipe</h2>
                  <label className="cad-row" style={{ gap: 6, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={liveSchemaCompile}
                      onChange={(e) => setLiveSchemaCompile(e.target.checked)}
                    />
                    <span>Live</span>
                  </label>
                </div>
                <p>
                  Active: <strong>{activeSchemaInfo.schema}</strong>
                  {activeSchemaInfo.archetype ? ` · ${activeSchemaInfo.archetype}` : ""}
                </p>

                <label style={{ display: "grid", gap: 4 }}>
                  <p>Starter Schema + Recipe Kit</p>
                  <select aria-label="Starter Schema Kit" value={kitId} onChange={(e) => selectStarterKit(e.target.value)}>
                    {STARTER_DECLARATIVE_SCHEMAS.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.label}
                      </option>
                    ))}
                    {kitId === "custom" && <option value="custom">Custom / Edited</option>}
                  </select>
                </label>

                <label style={{ display: "grid", gap: 4 }}>
                  <p>Seed Override From Built-in Archetype (21 defaults)</p>
                  <select
                    aria-label="Default Archetype Seed"
                    value={seedArchetypeSlug}
                    onChange={(e) => seedFromDefaultArchetype(e.target.value)}
                  >
                    {PRESETS.map((p) => (
                      <option key={p.slug} value={p.slug}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>

                {customSchemaArchetypes.length > 0 && (
                  <div className="cad-row">
                    {customSchemaArchetypes.map((arch) => (
                      <button
                        key={arch}
                        type="button"
                        className={activeSchemaInfo.archetype === arch ? "primary" : undefined}
                        onClick={() => {
                          const next = replaceRecipeArchetype(recipeDraft, arch);
                          setRecipeDraft(next);
                          applySchemaAndRecipe(schemaDraft, next, arch);
                        }}
                      >
                        {arch}
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <div className="cad-row" style={{ justifyContent: "space-between" }}>
                  <h2>Schema ({detectFormatLabel(schemaDraft, "Built-in defaults")})</h2>
                  <div className="cad-row">
                    <button type="button" onClick={() => schemaFileRef.current?.click()}>Load</button>
                    <button
                      type="button"
                      onClick={() => {
                        setKitId("custom");
                        setSchemaDraft("");
                        applySchemaAndRecipe("", recipeDraft, seedArchetypeSlug);
                      }}
                    >
                      Defaults
                    </button>
                  </div>
                </div>
                <textarea
                  aria-label="Declarative CAD Schema"
                  aria-invalid={Boolean(schemaError)}
                  placeholder="# Leave empty to use built-in CAD presets or kolmo/v1"
                  value={schemaDraft}
                  onChange={(e) => {
                    setKitId("custom");
                    setSchemaDraft(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      applySchemaAndRecipe(schemaDraft, recipeDraft, seedArchetypeSlug);
                    }
                  }}
                  spellCheck={false}
                />

                <div className="cad-row" style={{ justifyContent: "space-between" }}>
                  <h2>Recipe ({detectFormatLabel(recipeDraft, "Schema defaults")})</h2>
                  <button type="button" onClick={() => recipeFileRef.current?.click()}>Load</button>
                </div>
                <textarea
                  aria-label="CAD Recipe"
                  aria-invalid={Boolean(schemaError)}
                  placeholder={"archetype: fastback\nwheelR: 360\npaint: \"#ff2d95\""}
                  value={recipeDraft}
                  onChange={(e) => {
                    setKitId("custom");
                    setRecipeDraft(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      applySchemaAndRecipe(schemaDraft, recipeDraft, seedArchetypeSlug);
                    }
                  }}
                  spellCheck={false}
                  style={{ height: "8rem" }}
                />

                {schemaError && <p role="alert">{schemaError}</p>}

                <div className="cad-row">
                  <button
                    type="button"
                    className="primary"
                    style={{ flex: 1 }}
                    onClick={() => applySchemaAndRecipe(schemaDraft, recipeDraft, seedArchetypeSlug)}
                  >
                    Compile Schema + Recipe
                  </button>
                  <button type="button" onClick={() => setSideTab("params")}>
                    Sliders
                  </button>
                </div>
              </section>
            </>
          ) : sideTab === "yaml" ? (
            <section>
              <h2>kolmo/v1 YAML</h2>
              <p>Direct kolmo/v1 YAML → KhrCadDocument compiler.</p>
              <textarea
                value={yamlDraft}
                onChange={(e) => setYamlDraft(e.target.value)}
                spellCheck={false}
                style={{ height: "26rem", maxHeight: "none" }}
              />
              <button type="button" className="primary" onClick={applyYamlDraft}>
                Compile YAML
              </button>
            </section>
          ) : sideTab === "json" ? (
            <section>
              <h2>KhrCadDocument JSON</h2>
              <p>Lowered canonical document fed directly to &lt;KhrCad /&gt;.</p>
              <textarea
                value={jsonDraft}
                onChange={(e) => setJsonDraft(e.target.value)}
                spellCheck={false}
                style={{ height: "26rem", maxHeight: "none" }}
              />
              <button type="button" className="primary" onClick={applyJsonDraft}>
                Apply KhrCadDocument
              </button>
            </section>
          ) : sideTab === "vault" ? (
            <section>
              <h2>HF Vault ({vaultAssets.length.toLocaleString()})</h2>
              <p>pifreak/cubicwave-clean-glbs reference ghosts.</p>
              <input
                type="text"
                placeholder="Filter by name…"
                value={vaultQuery}
                onChange={(e) => setVaultQuery(e.target.value)}
                style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid var(--line)", background: "#1c2923", color: "inherit" }}
              />
              <select value={vaultCategory} onChange={(e) => setVaultCategory(e.target.value)}>
                {vaultCategories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              {vaultLoading ? (
                <p>Loading Hugging Face manifest…</p>
              ) : (
                <div style={{ display: "grid", gap: 6 }}>
                  {filteredVault.map((a, idx) => {
                    const rel = a.dest_relpath ?? a.relpath ?? a.path ?? `asset_${idx}`;
                    return (
                      <button
                        key={rel}
                        type="button"
                        onClick={() => void loadVaultAsset(a)}
                        style={{ justifyContent: "flex-start", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                        title={rel}
                      >
                        {rel.split("/").pop()} {a.joints ? `(${a.joints}j)` : ""}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          ) : (
            <section>
              <h2>Parameters ({doc.params?.length ?? 0})</h2>
              {(doc.params ?? []).length === 0 ? (
                <p>
                  No numeric <code>params</code> declared on this document. Open <strong>Schema</strong>, <strong>YAML</strong>, or <strong>JSON</strong> to add parametric handles or inspect its {doc.bodies.length} bodies.
                </p>
              ) : (
                (doc.params ?? []).map((p) => {
                  const val = resolved[p.id] ?? p.default;
                  const display = p.displayUnit ?? p.unit;
                  const step = editStep(p);
                  return (
                    <label key={p.id} className="cad-range">
                      <span>{p.label}</span>
                      <output>
                        {Number(convertCadValue(val, p.unit, display).toFixed(6))} {display}
                      </output>
                      <input
                        type="range"
                        disabled={p.expression !== undefined}
                        title={p.expression !== undefined ? String(p.expression) : undefined}
                        min={p.min}
                        max={p.max}
                        step={step}
                        value={val}
                        onChange={(e) => editParams({ [p.id]: e.target.valueAsNumber })}
                      />
                    </label>
                  );
                })
              )}
            </section>
          )}
        </aside>
      )}
    </div>
  );
}
