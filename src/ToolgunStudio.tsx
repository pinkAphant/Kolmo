import { readKolmoBundle, assetMetadataOptions } from "./cad/vehicleGlb.ts";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { resolveConfiguredVaultUrl, type VaultAssetEntry } from "./vault/client.ts";
import { loadKhrGlb, disposeKhrBundle } from "./cad/khr/index.ts";
import { type KolmoAssetBundle } from "./cad/bundle.ts";
import type { World } from "koota";
import { ARCHETYPE_SPECS as AIRCRAFT_SPECS, compileAircraftBundle, type VehicleArchetypeId as AircraftArchetypeId } from "./aircraft/index.ts";
import { WEAPON_ARCHETYPES, compileArmoryWeaponBundle, type ArmorySupportedArchetypeId } from "./firearms/index.ts";
import { HOUSE_PRESET_RECIPES, compileBuildingBundle } from "./buildings/index.ts";
import { disposeObjectTree } from "./cad/dispose.ts";
import {
    CAR_RECIPE_PRESETS,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
} from "./cars/index.ts";
import { discoverHumanoidBones } from "./humanoidClips.ts";
import { MELEE_PRESETS, compileMeleeBundle } from "./blades/index.ts";
import { HandheldSlotTrait, useStrictModeDispose } from "./playContext.ts";
import {
    SCREEN_ARCHETYPE_IDS,
    compileScreenBundle,
    stampScreenApertureAtHit,
    type ScreenArchetypeId,
} from "./screens/index.ts";
import { VESSEL_CATALOG, compileVesselBundle } from "./watercraft/index.ts";
import {
    ActorTrait,
    AssemblyTrait,
    TransformTrait,
    VehicleTrait,
    VelocityTrait,
    assemblySimQuery,
    kolmoActions,
    vehicleSimQuery,
} from "./ecs/index.ts";
import {
    DEFAULT_GATE_TARGETS,
    bakeGateAssetGlb,
    inspectAndNormalizeSiAsset,
    loadRawGatePreview,
    type GateAssetKind,
    type GateBakeResult,
    type GateSizeAxis,
    type RawGatePreview,
} from "./gate.ts";
import {
    DEFAULT_PERSON_RECIPE,
    compilePersonBundle,
    type GarmentPresetId,
    type GarmentSlot,
    type WardrobeLayerSpec,
} from "./people/index.ts";
import { DEFAULT_SUIKA_TIERS } from "./Suika.tsx";
import { C12LayoutModuleSchema } from "./authoring/index.ts";
import { useKolmoMcpStore } from "./mcp/index.ts";
import type { KolmoArmedAsset, ToolgunMode } from "./Toolgun.tsx";
import type { KolmoC12PieceKind } from "./buildings/placement.ts";

const CONFIGURED_VAULT_ORIGIN = resolveConfiguredVaultUrl();

const C12_KINDS: readonly KolmoC12PieceKind[] = [
    "FoundationSquare",
    "FoundationTriangle",
    "Street",
    "Wall",
    "Doorway",
    "DoorLeaf",
    "Floor",
    "FloorTriangle",
    "Roof",
    "RoofTriangle",
    "Stairs",
];

const C12_LABELS: Readonly<Record<KolmoC12PieceKind, string>> = {
    FoundationSquare: "Square Foundation",
    FoundationTriangle: "Triangle Foundation",
    Street: "Street Slab",
    Wall: "Window Wall",
    Doorway: "Doorway",
    DoorLeaf: "Hinged Door",
    Floor: "Upper Floor",
    FloorTriangle: "Triangle Floor",
    Roof: "Flat Roof",
    RoofTriangle: "Triangle Roof",
    Stairs: "Staircase",
};

const BUILTIN_VEHICLES: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly subtitle: string;
    readonly build: () => KolmoAssetBundle;
}> = [
    {
        id: "preset-group-b-rally",
        label: CAR_RECIPE_PRESETS["group-b-rally"].label,
        subtitle: "AWD Rally Coupe",
        build: () => compileKolmogorovRecipeBundle("group-b-rally"),
    },
    {
        id: "preset-drift-coupe",
        label: CAR_RECIPE_PRESETS["drift-coupe"]?.label ?? "Drift Coupe",
        subtitle: "RWD Drift Coupe",
        build: () => compileKolmogorovRecipeBundle("drift-coupe"),
    },
    {
        id: "preset-sand-hypercar",
        label: CAR_RECIPE_PRESETS["sand-hypercar"]?.label ?? "Sand Hypercar",
        subtitle: "AWD Thruster Hypercar",
        build: () => compileKolmogorovRecipeBundle("sand-hypercar"),
    },
    {
        id: "preset-baja-trophy",
        label: CAR_RECIPE_PRESETS["baja-trophy"].label,
        subtitle: "4x4 Desert Pickup",
        build: () => compileKolmogorovRecipeBundle("baja-trophy"),
    },
    {
        id: "preset-kei-truck",
        label: CAR_RECIPE_PRESETS["kei-truck"].label,
        subtitle: "Compact Utility Truck",
        build: () => compileKolmogorovRecipeBundle("kei-truck"),
    },
    {
        id: "preset-rock-crawler",
        label: CAR_RECIPE_PRESETS["rock-crawler"].label,
        subtitle: "Trail Rock Crawler",
        build: () => compileKolmogorovRecipeBundle("rock-crawler"),
    },
    {
        id: "preset-sedan-4door",
        label: "Touring 4-Door Sedan",
        subtitle: "Street Saloon",
        build: () =>
            compileKolmogorovRecipeBundle({
                archetype: "car-4door-trunk",
                finish: "factory-gloss",
                bodyColorHex: "#1d4ed8",
                drivetrain: "rwd",
                tireRadius: 0.33,
                tireWidth: 0.22,
                wheelPreset: "five-spoke",
            }),
    },
    {
        id: "preset-spacecraft",
        label: "Orbital Shuttle",
        subtitle: "6-DOF Thruster Craft",
        build: () => compileKolmogorovSpacecraftBundle(0x5281c404),
    },
];

const BUILTIN_AIRCRAFT_IDS: readonly AircraftArchetypeId[] = [
    "helicopter",
    "quad-drone",
    "prop-plane",
    "supersonic-jet",
    "starfighter",
    "jetpack",
];

const BUILTIN_ARMORY_IDS: readonly ArmorySupportedArchetypeId[] = [
    "pistol",
    "revolver",
    "smg",
    "shotgun",
    "bolt-rifle",
    "rotary-gl",
    "rpg",
];

const SCREEN_LABELS: Readonly<Record<ScreenArchetypeId, { readonly label: string; readonly subtitle: string }>> = {
    "crt-tv": { label: "CRT Television", subtitle: "0.48×0.36 m RGB CRT · Socket_Screen" },
    "flat-monitor": { label: "Flat Desk Monitor", subtitle: "16:9 RGB LCD · Socket_Screen" },
    "arcade-cabinet": { label: "Arcade Cabinet", subtitle: "Dual Socket_Screen + Marquee" },
    jumbotron: { label: "Arena Jumbotron", subtitle: "9.6×5.4 m Kinematic LED Wall" },
    "smart-phone": { label: "Glass Smartphone", subtitle: "Socket_Screen + Socket_Hand_R" },
    "y2k-phone": { label: "Y2K Bar Phone", subtitle: "Mono LCD + Socket_Hand_R" },
    "toolgun-deck": { label: "Toolgun Deck", subtitle: "Raked VFD + Socket_Hand_R" },
    "car-headunit": { label: "1-DIN Car Headunit", subtitle: "Aft-Facing VFD Stereo" },
    "appliance-vfd": { label: "Countertop Appliance", subtitle: "VFD + Revolute Door Joint" },
    "led-marquee": { label: "LED Marquee Sign", subtitle: "1.80×0.32 m Kinematic LED Bar" },
    "fuel-totem": { label: "Fuel Price Totem", subtitle: "4.8 m Kinematic · 3× VFD Bays" },
    "cash-register": { label: "Cash Register POS", subtitle: "Dual VFD + Prismatic Drawer" },
};

const FIXED_SCREEN_IDS: ReadonlySet<ScreenArchetypeId> = new Set(["jumbotron", "led-marquee", "fuel-totem"]);

const GATE_KINDS: readonly GateAssetKind[] = ["vehicle", "character", "handheld", "building", "prop", "junk"];
const TOOLGUN_MODES: readonly ToolgunMode[] = ["spawn", "wheel", "c12", "suika", "terrain", "shatter", "decal", "inspect"];

const PERSON_OUTFIT_PRESETS: ReadonlyArray<{
    readonly id: GarmentPresetId;
    readonly label: string;
    readonly slot: GarmentSlot;
    readonly defaultColor: string;
}> = [
    { id: "tank", label: "Tank Top", slot: "top", defaultColor: "#38bdf8" },
    { id: "vest", label: "Utility Vest", slot: "vest", defaultColor: "#f59e0b" },
    { id: "crop-jacket", label: "Crop Jacket", slot: "jacket", defaultColor: "#9333ea" },
    { id: "cargo-pants", label: "Cargo Pants", slot: "bottom", defaultColor: "#334155" },
    { id: "denim-shorts", label: "Denim Shorts", slot: "bottom", defaultColor: "#2563eb" },
];
const PERSON_GARMENT_SLOTS: readonly GarmentSlot[] = ["top", "vest", "jacket", "bottom", "dress", "skirt", "shoes", "belt"];

export type ToolgunStudioTab = "catalog" | "import" | "tools" | "person";

export interface ToolgunStudioProps {
    readonly open: boolean;
    readonly initialTab?: ToolgunStudioTab;
    readonly onClose: () => void;
    readonly world: World;
    readonly mode: ToolgunMode;
    readonly worldEdits?: import("./worldEdits.ts").WorldEdits;
    readonly onModeChange: (mode: ToolgunMode) => void;
    readonly armedAsset: KolmoArmedAsset | null;
    readonly onArmAsset: (asset: KolmoArmedAsset) => void;
    readonly onMountActorBundle: (bundle: KolmoAssetBundle | null) => void;
    readonly onEquipHeldBundle: (bundle: KolmoAssetBundle | null) => void;
    readonly c12Piece: KolmoC12PieceKind;
    readonly onC12PieceChange: (piece: KolmoC12PieceKind) => void;
    readonly yawStep: number;
    readonly onYawStepChange: (step: number) => void;
    readonly suikaTier: number;
    readonly onSuikaTierChange: (tier: number) => void;
    readonly onClearWorldSpawns: () => void;
}

const S_BACKDROP: React.CSSProperties = {
    position: "fixed",
    inset: 0,
    zIndex: 180,
    background: "rgba(5, 8, 13, 0.72)",
    backdropFilter: "blur(5px)",
    color: "#e2e8f0",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontSize: 12,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    padding: "max(10px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left))",
    pointerEvents: "auto",
    userSelect: "none",
};

const S_SHEET: React.CSSProperties = {
    width: "min(980px, 100%)",
    maxHeight: "min(88dvh, 760px)",
    display: "flex",
    flexDirection: "column",
    background: "oklch(0.13 0.014 255 / 0.96)",
    border: "1px solid oklch(0.30 0.02 250)",
    borderRadius: 8,
    boxShadow: "0 16px 48px rgba(0, 0, 0, 0.6)",
    overflow: "hidden",
};

const S_TOPBAR: React.CSSProperties = {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: "10px 14px",
    borderBottom: "1px solid oklch(0.28 0.02 250)",
    background: "oklch(0.15 0.016 255)",
};

const S_BTN: React.CSSProperties = {
    background: "oklch(0.20 0.02 252)",
    color: "#e2e8f0",
    border: "1px solid oklch(0.34 0.025 250)",
    borderRadius: 6,
    minHeight: 36,
    padding: "6px 12px",
    fontFamily: "inherit",
    fontSize: 12,
    cursor: "pointer",
    touchAction: "manipulation",
};

const S_BTN_ACTIVE: React.CSSProperties = {
    ...S_BTN,
    background: "oklch(0.27 0.06 235)",
    borderColor: "#38bdf8",
    color: "#38bdf8",
    fontWeight: 700,
};

const S_INPUT: React.CSSProperties = {
    background: "oklch(0.12 0.012 255)",
    color: "#f8fafc",
    border: "1px solid oklch(0.30 0.02 250)",
    borderRadius: 6,
    minHeight: 36,
    padding: "5px 10px",
    fontFamily: "inherit",
    // >= 16px prevents iOS Safari forced viewport auto-zoom on input focus
    fontSize: 16,
};

function C12LayoutEditor(): React.JSX.Element {
    const modules = useKolmoMcpStore((s) => s.placedC12Modules);
    const [selectedId, setSelectedId] = useState("");
    const [status, setStatus] = useState("");
    const [importing, setImporting] = useState(false);
    const selected = modules.find((module) => module.instanceId === selectedId);

    function saveModule(event: React.FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const result = C12LayoutModuleSchema.safeParse({
            instanceId: selected?.instanceId ?? "new",
            kind: fields.get("kind"),
            position: [Number(fields.get("x")), Number(fields.get("y")), Number(fields.get("z"))],
            yawStep: Number(fields.get("yawStep")),
        });
        if (!result.success) {
            setStatus("Enter finite coordinates and select a valid module and rotation.");
            return;
        }
        const store = useKolmoMcpStore.getState();
        const { kind, position: [x, y, z], yawStep } = result.data;
        if (selected) {
            store.updateC12Module(result.data);
        } else {
            setSelectedId(store.placeC12Module({ kind, x, y, z, yawStep }).instanceId);
        }
        setStatus(selected ? "Module updated in the game." : "Module added to the game.");
    }

    async function importLayout(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file) return;
        setImporting(true);
        try {
            const layout = useKolmoMcpStore.getState().loadC12Layout(JSON.parse(await file.text()));
            setSelectedId("");
            setStatus(`Loaded ${layout.modules.length} modules.`);
        } catch (error) {
            setStatus(`Could not load the layout. ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            setImporting(false);
        }
    }

    function downloadLayout(): void {
        const layout = useKolmoMcpStore.getState().getC12Layout();
        const url = URL.createObjectURL(new Blob([JSON.stringify(layout, null, 2) + "\n"], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "c12-layout.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    const row: React.CSSProperties = { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" };
    const field: React.CSSProperties = { display: "grid", gap: 4 };
    return (
        <section aria-labelledby="kolmo-c12-layout-title" style={{ display: "grid", gap: 8 }}>
            <h3 id="kolmo-c12-layout-title" style={{ margin: 0 }}>Shared C12 Layout</h3>
            <label style={field}>
                Layout module
                <select style={S_INPUT} value={selected?.instanceId ?? ""} onChange={(event) => setSelectedId(event.target.value)}>
                    <option value="">New module</option>
                    {modules.map(({ instanceId, kind }) => (
                        <option key={instanceId} value={instanceId}>{C12_LABELS[kind]} · {instanceId}</option>
                    ))}
                </select>
            </label>
            <form key={JSON.stringify(selected ?? null)} style={row} onSubmit={saveModule}>
                <label style={field}>
                    Piece
                    <select name="kind" defaultValue={selected?.kind ?? "Wall"} style={S_INPUT}>
                        {C12_KINDS.map((kind) => <option key={kind} value={kind}>{C12_LABELS[kind]}</option>)}
                    </select>
                </label>
                {(["x", "y", "z"] as const).map((axis, index) => (
                    <label key={axis} style={field}>
                        {axis.toUpperCase()} (m)
                        <input name={axis} type="number" required step="any" style={{ ...S_INPUT, width: "7ch" }}
                            defaultValue={selected?.position[index] ?? (axis === "z" ? 6 : 0)} />
                    </label>
                ))}
                <label style={field}>
                    Yaw
                    <select name="yawStep" defaultValue={selected?.yawStep ?? 0} style={S_INPUT}>
                        {Array.from({ length: 12 }, (_, step) => <option key={step} value={step}>{step * 30}°</option>)}
                    </select>
                </label>
                <button type="submit" style={S_BTN_ACTIVE}>{selected ? "Apply Changes" : "Add Module"}</button>
                {selected && <button type="button" style={S_BTN} onClick={() => {
                    useKolmoMcpStore.getState().removeC12Module(selected.instanceId);
                    setSelectedId("");
                    setStatus("Module removed from the game.");
                }}>Remove Module</button>}
            </form>
            <div style={row}>
                <button type="button" style={S_BTN} onClick={downloadLayout}>Download Layout JSON</button>
                <label style={field}>
                    Replace Layout from JSON
                    <input type="file" accept=".json,application/json" disabled={importing} onChange={importLayout} />
                </label>
            </div>
            <div role="status" style={{ whiteSpace: "pre-wrap" }}>{status}</div>
        </section>
    );
}

interface CloudLibraryEntry extends VaultAssetEntry {
    readonly resolvedUrl: string;
}

function slugifyModelName(name: string): string {
    const cleaned = name
        .trim()
        .replace(/\.glb$/i, "")
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .toLowerCase();
    return cleaned || "model";
}

function categoryFolderForKind(kind: GateAssetKind): string {
    switch (kind) {
        case "vehicle":
            return "cars";
        case "character":
            return "characters";
        case "handheld":
            return "weapons";
        case "building":
            return "houses";
        case "junk":
            return "junk";
        default:
            return "props";
    }
}

function resolveActiveAssetOrigin(): string {
    if (CONFIGURED_VAULT_ORIGIN) return CONFIGURED_VAULT_ORIGIN;
    if (typeof window !== "undefined" && window.location?.origin) {
        return window.location.origin;
    }
    throw new Error(
        "Missing required asset vault origin: configure VITE_KOLMO_VAULT_URL (or KOLMO_VAULT_URL) or serve /api/assets/* on same-origin.",
    );
}

async function fetchLibraryTree(prefix: string): Promise<{
    readonly folders: readonly string[];
    readonly items: readonly CloudLibraryEntry[];
}> {
    const cleanPfx = prefix.trim().replace(/^\/+/, "");
    const qs = cleanPfx ? `?prefix=${encodeURIComponent(cleanPfx)}` : "";
    const assetOrigin = resolveActiveAssetOrigin();
    const treeUrl = `${assetOrigin}/api/assets/tree${qs}`;

    const res = await fetch(treeUrl, { headers: { Accept: "application/json" } });
    if (!res.ok) {
        throw new Error(
            `Asset vault tree failed (${res.status}) at ${treeUrl}. Bind R2 / kolmoMcpBridgePlugin() or set VITE_KOLMO_VAULT_URL.`,
        );
    }
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("json")) {
        throw new Error(
            `Asset vault endpoint ${treeUrl} returned "${ct || "non-JSON"}". Bind R2 / kolmoMcpBridgePlugin() or set VITE_KOLMO_VAULT_URL.`,
        );
    }
    const data = (await res.json()) as {
        folders?: readonly string[];
        items?: ReadonlyArray<VaultAssetEntry & { url?: string }>;
    };
    if (!Array.isArray(data.items)) {
        throw new Error(`Asset vault endpoint ${treeUrl} returned invalid payload (missing items[]).`);
    }
    const items: CloudLibraryEntry[] = data.items
        .filter((it) => /\.glb$/i.test(it.key))
        .map((it) => ({
            key: it.key,
            size: it.size,
            etag: it.etag,
            uploaded: it.uploaded,
            resolvedUrl:
                it.url && /^https?:\/\//i.test(it.url)
                    ? it.url
                    : `${assetOrigin}${it.url?.startsWith("/") ? it.url : `/assets/${it.key}`}`,
        }));
    return { folders: Array.isArray(data.folders) ? data.folders : [], items };
}

async function saveGlbToCloudLibrary(key: string, glb: ArrayBuffer): Promise<string> {
    const cleanKey = key.replace(/^\/+/, "");
    const origin = resolveActiveAssetOrigin();
    const putUrl = `${origin}/api/assets/${cleanKey}`;
    const res = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "model/gltf-binary" },
        body: glb,
    });
    if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson?.error) detail = `${detail}: ${errJson.error}`;
        } catch {
            // keep HTTP status message
        }
        throw new Error(
            `Save failed at ${putUrl} (${detail}). Configure your own R2 bucket / kolmoMcpBridgePlugin() or VITE_KOLMO_VAULT_URL.`,
        );
    }
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("json")) {
        throw new Error(
            `Save failed at ${putUrl}: endpoint returned "${ct || "non-JSON"}". Configure your own R2 bucket / kolmoMcpBridgePlugin() or VITE_KOLMO_VAULT_URL.`,
        );
    }
    return `${origin}/assets/${cleanKey}`;
}

interface StampedScreenOverride {
    readonly position: readonly [number, number, number];
    readonly quaternion: readonly [number, number, number, number];
    readonly screenSizeM: readonly [number, number];
}

function GatePreviewCanvas({
    preview,
    gateKind,
    rotDeg,
    sizeAxis,
    targetMetres,
    stampedScreen,
    onStampScreen,
}: {
    readonly preview: RawGatePreview | null;
    readonly gateKind: GateAssetKind;
    readonly rotDeg: readonly [number, number, number];
    readonly sizeAxis: GateSizeAxis;
    readonly targetMetres: number;
    readonly stampedScreen: StampedScreenOverride | null;
    readonly onStampScreen: (stamped: StampedScreenOverride) => void;
}): React.JSX.Element {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const glRef = useRef<{
        renderer: THREE.WebGLRenderer;
        scene: THREE.Scene;
        cam: THREE.PerspectiveCamera;
        holder: THREE.Group;
        overlay: THREE.Group;
    } | null>(null);
    const holderOwnedGeosRef = useRef<Set<THREE.BufferGeometry>>(new Set());
    const holderOwnedMatsRef = useRef<Set<THREE.Material>>(new Set());

    const disposeHolderClones = useCallback(() => {
        for (const geo of holderOwnedGeosRef.current) {
            geo.dispose();
        }
        holderOwnedGeosRef.current.clear();
        for (const mat of holderOwnedMatsRef.current) {
            mat.dispose();
        }
        holderOwnedMatsRef.current.clear();
    }, []);

    // Mount persistent WebGL context once (zero context churn on clicks/rotations)
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        let renderer: THREE.WebGLRenderer | null = null;
        try {
            renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
        } catch {
            return;
        }
        renderer.setSize(300, 220, false);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

        const scene = new THREE.Scene();
        scene.background = new THREE.Color("#0b0f17");
        const grid = new THREE.GridHelper(10, 10, 0x38bdf8, 0x1e293b);
        scene.add(grid);

        const fwdArrow = new THREE.ArrowHelper(
            new THREE.Vector3(0, 0, 1),
            new THREE.Vector3(0, 0.02, 0),
            1.6,
            0x38bdf8,
            0.28,
            0.16,
        );
        scene.add(fwdArrow);

        const amb = new THREE.AmbientLight(0xffffff, 0.9);
        const sun = new THREE.DirectionalLight(0xffffff, 1.8);
        sun.position.set(4, 7, 5);
        scene.add(amb, sun);

        const cam = new THREE.PerspectiveCamera(42, 300 / 220, 0.05, 500);
        cam.position.set(2.6, 1.9, 3.1);
        cam.lookAt(0, 0.6, 0);

        const holder = new THREE.Group();
        const overlay = new THREE.Group();
        scene.add(holder, overlay);

        glRef.current = { renderer, scene, cam, holder, overlay };
        renderer.render(scene, cam);
        return () => {
            glRef.current = null;
            while (holder.children.length > 0) {
                holder.remove(holder.children[0]!);
            }
            disposeHolderClones();
            while (overlay.children.length > 0) {
                const child = overlay.children[0]!;
                overlay.remove(child);
                disposeObjectTree(child, { disposeTextures: false });
            }
            grid.geometry.dispose();
            const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
            for (const m of gridMats) m.dispose();
            disposeObjectTree(fwdArrow, { disposeTextures: false });
            amb.dispose();
            sun.dispose();
            renderer?.dispose();
        };
    }, [disposeHolderClones]);

    // Update normalized preview mesh + camera framing without touching the WebGL context
    useEffect(() => {
        const ctx = glRef.current;
        if (!ctx) return;
        const { renderer, scene, cam, holder } = ctx;
        while (holder.children.length > 0) {
            holder.remove(holder.children[0]!);
        }
        disposeHolderClones();

        if (preview) {
            const sourceGeos = new Set<THREE.BufferGeometry>();
            const sourceMats = new Set<THREE.Material>();
            preview.scene.traverse((obj) => {
                const mesh = obj as THREE.Mesh;
                if (mesh.geometry) sourceGeos.add(mesh.geometry);
                if (mesh.material) {
                    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                    for (const m of mats) sourceMats.add(m);
                }
            });

            const clone = preview.scene.clone(true);
            clone.rotation.set(
                THREE.MathUtils.degToRad(rotDeg[0]),
                THREE.MathUtils.degToRad(rotDeg[1]),
                THREE.MathUtils.degToRad(rotDeg[2]),
            );
            clone.updateMatrixWorld(true);
            const rawBox = new THREE.Box3().setFromObject(clone);
            if (!rawBox.isEmpty()) {
                const sz = rawBox.getSize(new THREE.Vector3());
                const span =
                    sizeAxis === "x"
                        ? sz.x
                        : sizeAxis === "y"
                          ? sz.y
                          : sizeAxis === "z"
                            ? sz.z
                            : Math.max(sz.x, sz.y, sz.z);
                const s = Math.max(0.02, targetMetres) / Math.max(1e-4, span);
                clone.scale.multiplyScalar(s);
                inspectAndNormalizeSiAsset(
                    clone,
                    { min: 0.01, max: 2000 },
                    {
                        bake: true,
                        groundAndCenter: true,
                        flattenHierarchy: gateKind === "building" || gateKind === "prop" || gateKind === "junk",
                    },
                );
                clone.traverse((obj) => {
                    const mesh = obj as THREE.Mesh;
                    if (mesh.geometry && !sourceGeos.has(mesh.geometry)) {
                        holderOwnedGeosRef.current.add(mesh.geometry);
                    }
                    if (mesh.material) {
                        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                        for (const m of mats) {
                            if (!sourceMats.has(m)) {
                                holderOwnedMatsRef.current.add(m);
                            }
                        }
                    }
                });
                holder.add(clone);
                holder.updateMatrixWorld(true);

                const scaledBox = new THREE.Box3().setFromObject(clone);
                const fitSpan = Math.max(1.2, Math.max(sz.x, sz.y, sz.z) * s);
                cam.position.set(fitSpan * 1.15, fitSpan * 0.85, fitSpan * 1.35);
                cam.lookAt(0, (scaledBox.max.y - scaledBox.min.y) * 0.42, 0);
            }
        } else {
            cam.position.set(2.6, 1.9, 3.1);
            cam.lookAt(0, 0.6, 0);
        }

        renderer.render(scene, cam);
    }, [preview, gateKind, rotDeg, sizeAxis, targetMetres, disposeHolderClones]);

    // Update live cyan Socket_Screen overlay quad in place (zero context churn)
    useEffect(() => {
        const ctx = glRef.current;
        if (!ctx) return;
        const { renderer, scene, cam, overlay } = ctx;
        while (overlay.children.length > 0) {
            const child = overlay.children[0]!;
            overlay.remove(child);
            child.traverse((obj) => {
                const mesh = obj as THREE.Mesh | THREE.LineSegments;
                if (mesh.geometry) mesh.geometry.dispose();
                if (mesh.material) {
                    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                    for (const m of mats) m.dispose();
                }
            });
        }

        if (stampedScreen) {
            const [w, h] = stampedScreen.screenSizeM;
            const q = new THREE.Quaternion(
                stampedScreen.quaternion[0],
                stampedScreen.quaternion[1],
                stampedScreen.quaternion[2],
                stampedScreen.quaternion[3],
            ).normalize();
            const n = new THREE.Vector3(0, 0, 0.0025).applyQuaternion(q);
            const marker = new THREE.Group();
            marker.position.set(
                stampedScreen.position[0] + n.x,
                stampedScreen.position[1] + n.y,
                stampedScreen.position[2] + n.z,
            );
            marker.quaternion.copy(q);

            const quadGeo = new THREE.PlaneGeometry(w, h);
            const quadMat = new THREE.MeshBasicMaterial({
                color: 0x00f5ff,
                transparent: true,
                opacity: 0.34,
                side: THREE.DoubleSide,
                depthTest: false,
            });
            marker.add(new THREE.Mesh(quadGeo, quadMat));

            const edgeGeo = new THREE.EdgesGeometry(quadGeo);
            const edgeMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, depthTest: false });
            marker.add(new THREE.LineSegments(edgeGeo, edgeMat));
            overlay.add(marker);
        }

        renderer.render(scene, cam);
    }, [stampedScreen]);

    const handleCanvasPointerDown = useCallback(
        (e: React.PointerEvent<HTMLCanvasElement>) => {
            const canvas = canvasRef.current;
            const ctx = glRef.current;
            if (!canvas || !ctx || !preview) return;
            const rect = canvas.getBoundingClientRect();
            const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), ctx.cam);
            const hits = raycaster.intersectObjects(ctx.holder.children, true);
            const hit = hits.find((h) => (h.object as THREE.Mesh).isMesh && typeof h.faceIndex === "number");
            if (!hit || typeof hit.faceIndex !== "number") return;
            try {
                const res = stampScreenApertureAtHit(ctx.holder, hit.object as THREE.Mesh, hit.faceIndex, {
                    rayDirection: [raycaster.ray.direction.x, raycaster.ray.direction.y, raycaster.ray.direction.z],
                });
                onStampScreen({
                    position: res.pose.position,
                    quaternion: res.pose.quaternion,
                    screenSizeM: res.screenSizeM,
                });
            } catch {
                // Ignore degenerate triangle clicks
            }
        },
        [preview, onStampScreen],
    );

    return (
        <canvas
            ref={canvasRef}
            width={300}
            height={220}
            onPointerDown={handleCanvasPointerDown}
            title="Tap any flat display face to stamp Socket_Screen"
            style={{
                width: "100%",
                maxWidth: 320,
                height: "auto",
                aspectRatio: "300 / 220",
                border: "1px solid oklch(0.28 0.02 250)",
                borderRadius: 6,
                background: "#0b0f17",
                cursor: preview ? "crosshair" : "default",
                touchAction: "none",
            }}
        />
    );
}

export default function ToolgunStudio({
    open,
    initialTab,
    onClose,
    world,
    mode,
    onModeChange,
    worldEdits,
    armedAsset,
    onArmAsset,
    onMountActorBundle,
    onEquipHeldBundle,
    c12Piece,
    onC12PieceChange,
    yawStep,
    onYawStepChange,
    suikaTier,
    onSuikaTierChange,
    onClearWorldSpawns,
}: ToolgunStudioProps): React.JSX.Element | null {
    const [tab, setTab] = useState<ToolgunStudioTab>(initialTab ?? "catalog");

    useEffect(() => {
        if (open && initialTab) {
            setTab(initialTab);
        }
    }, [open, initialTab]);

    // Person & Wardrobe tab state
    const [personHeightM, setPersonHeightM] = useState<number>(DEFAULT_PERSON_RECIPE.heightM);
    const [personFrameBlend, setPersonFrameBlend] = useState<number>(DEFAULT_PERSON_RECIPE.frameBlend);
    const [personShoulders, setPersonShoulders] = useState<number>(DEFAULT_PERSON_RECIPE.shoulderWidth);
    const [personHips, setPersonHips] = useState<number>(DEFAULT_PERSON_RECIPE.hipWidth);
    const [personMuscle, setPersonMuscle] = useState<number>(DEFAULT_PERSON_RECIPE.muscle);
    const [personChestLeft, setPersonChestLeft] = useState<number>(DEFAULT_PERSON_RECIPE.chestLeft);
    const [personChestRight, setPersonChestRight] = useState<number>(DEFAULT_PERSON_RECIPE.chestRight);
    const [personLinkChestLR, setPersonLinkChestLR] = useState<boolean>(DEFAULT_PERSON_RECIPE.linkChestLR);
    const [personPresets, setPersonPresets] = useState<readonly GarmentPresetId[]>(["tank", "cargo-pants"]);
    const [customGarmentSlot, setCustomGarmentSlot] = useState<GarmentSlot>("jacket");
    const [customGarments, setCustomGarments] = useState<
        ReadonlyArray<{ readonly name: string; readonly slot: GarmentSlot; readonly bundle: KolmoAssetBundle }>
    >([]);
    const [personStatus, setPersonStatus] = useState<string>("");

    // Import Model tab state
    const [rawName, setRawName] = useState<string>("");
    const [rawBytes, setRawBytes] = useState<ArrayBuffer | null>(null);
    const [preview, setPreview] = useState<RawGatePreview | null>(null);
    const [gateKind, setGateKind] = useState<GateAssetKind>("vehicle");
    const [rotDeg, setRotDeg] = useState<[number, number, number]>([0, 0, 0]);
    const [sizeAxis, setSizeAxis] = useState<GateSizeAxis>("z");
    const [targetMetres, setTargetMetres] = useState<number>(4.4);
    const [massKg, setMassKg] = useState<number>(1320);
    const [engineHp, setEngineHp] = useState<number>(240);
    const [baked, setBaked] = useState<GateBakeResult | null>(null);
    const [gateStatus, setGateStatus] = useState<string>("");
    const [gateBusy, setGateBusy] = useState<boolean>(false);
    const bakeSeqRef = useRef(0);
    const previewSeqRef = useRef(0);
    const mountedRef = useRef(true);
    const handedOffBundlesRef = useRef<WeakSet<KolmoAssetBundle>>(new WeakSet());
    const liveGarmentsRef = useRef<Set<KolmoAssetBundle>>(new Set());
    const appliedGarmentsRef = useRef<WeakSet<KolmoAssetBundle>>(new WeakSet());

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const disposeBakeResult = useCallback((res: GateBakeResult) => {
        const seen = new Set<KolmoAssetBundle>();
        if (!handedOffBundlesRef.current.has(res.bundle)) {
            seen.add(res.bundle);
            disposeKhrBundle(res.bundle, { disposeTemplate: true });
        }
        if (res.splitItems) {
            for (const it of res.splitItems) {
                if (seen.has(it.bundle) || handedOffBundlesRef.current.has(it.bundle)) continue;
                seen.add(it.bundle);
                disposeKhrBundle(it.bundle, { disposeTemplate: true });
            }
        }
    }, []);

    const disposeGarmentBundle = useCallback((bundle: KolmoAssetBundle) => {
        if (appliedGarmentsRef.current.has(bundle)) {
            // `compilePersonBundle` clones garment materials while sharing loaded textures with the live avatar.
            disposeObjectTree(bundle.scene, { disposeTextures: false });
        } else {
            disposeKhrBundle(bundle, { disposeTemplate: true });
        }
    }, []);

    useStrictModeDispose(preview, (p) => {
        disposeObjectTree(p.scene, { disposeTextures: true });
    });
    useStrictModeDispose(baked, disposeBakeResult);
    useStrictModeDispose(liveGarmentsRef.current, (set) => {
        for (const bundle of set) {
            disposeGarmentBundle(bundle);
        }
        set.clear();
    });

    // Cloud Catalog state
    const [vaultPrefix, setVaultPrefix] = useState<string>("");
    const [vaultSearch, setVaultSearch] = useState<string>("");
    const [vaultFolders, setVaultFolders] = useState<readonly string[]>([]);
    const [vaultItems, setVaultItems] = useState<readonly CloudLibraryEntry[]>([]);
    const [vaultBusy, setVaultBusy] = useState<boolean>(false);
    const [vaultStatus, setVaultStatus] = useState<string>("");
    const [stampedScreen, setStampedScreen] = useState<StampedScreenOverride | null>(null);
    const [autoStampScreen, setAutoStampScreen] = useState<boolean>(false);
    const loadedOnceRef = useRef(false);

    const refreshCatalog = useCallback(
        async (prefixOverride?: string) => {
            const pfx = prefixOverride !== undefined ? prefixOverride : vaultPrefix;
            setVaultBusy(true);
            setVaultStatus("Loading cloud models...");
            try {
                const tree = await fetchLibraryTree(pfx);
                setVaultFolders(tree.folders);
                setVaultItems(tree.items);
                setVaultStatus(`${tree.items.length} cloud models`);
            } catch (err) {
                setVaultItems([]);
                setVaultFolders([]);
                setVaultStatus(`Offline (${err instanceof Error ? err.message : String(err)})`);
            } finally {
                setVaultBusy(false);
            }
        },
        [vaultPrefix],
    );

    useEffect(() => {
        if (open && tab === "catalog" && !loadedOnceRef.current && !vaultBusy) {
            loadedOnceRef.current = true;
            void refreshCatalog("");
        }
    }, [open, tab, vaultBusy, refreshCatalog]);

    const selectGateKind = useCallback((k: GateAssetKind) => {
        setGateKind(k);
        const def = DEFAULT_GATE_TARGETS[k];
        setSizeAxis(def.sizeAxis);
        setTargetMetres(def.targetMetres);
    }, []);

    // Auto-prepare playable bundle whenever rawBytes or orientation/size parameters change
    useEffect(() => {
        if (!rawBytes) return;
        const seq = ++bakeSeqRef.current;
        let cancelled = false;
        setGateBusy(true);
        setGateStatus("Preparing model...");
        void bakeGateAssetGlb(rawBytes, {
            kind: gateKind,
            rotDeg,
            sizeAxis,
            targetMetres,
            massKg: gateKind === "vehicle" ? massKg : undefined,
            engineHorsepower: gateKind === "vehicle" ? engineHp : undefined,
            stampScreen: autoStampScreen && !stampedScreen,
            screenSocketOverride: stampedScreen ?? undefined,
        })
            .then((res) => {
                if (cancelled || seq !== bakeSeqRef.current) {
                    disposeBakeResult(res);
                    return;
                }
                setBaked(res);
                const r2 = (n: number): string => n.toFixed(2);
                setGateStatus(
                    `Ready: ${r2(res.sizeM[0])} × ${r2(res.sizeM[1])} × ${r2(res.sizeM[2])} m (${(res.glb.byteLength / 1024).toFixed(1)} KB)`,
                );
            })
            .catch((err) => {
                if (cancelled || seq !== bakeSeqRef.current) return;
                setGateStatus(`Import error: ${err instanceof Error ? err.message : String(err)}`);
            })
            .finally(() => {
                if (!cancelled && seq === bakeSeqRef.current) {
                    setGateBusy(false);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [rawBytes, gateKind, rotDeg, sizeAxis, targetMetres, massKg, engineHp, stampedScreen, autoStampScreen, disposeBakeResult]);

    const ingestRawFile = useCallback(async (name: string, bytes: ArrayBuffer) => {
        const seq = ++previewSeqRef.current;
        setGateBusy(true);
        setGateStatus(`Reading ${name}...`);
        setBaked(null);
        setStampedScreen(null);
        try {
            const prev = await loadRawGatePreview(bytes);
            if (!mountedRef.current || seq !== previewSeqRef.current) {
                disposeObjectTree(prev.scene, { disposeTextures: true });
                return;
            }
            const cleanTitle = name.replace(/\.glb$/i, "");
            setRawName(cleanTitle);
            setPreview(prev);
            const guessedKind: GateAssetKind = prev.boneCount >= 12 ? "character" : "vehicle";
            const def = DEFAULT_GATE_TARGETS[guessedKind];
            setGateKind(guessedKind);
            setSizeAxis(def.sizeAxis);
            setTargetMetres(def.targetMetres);
            setRawBytes(bytes);
        } catch (err) {
            if (!mountedRef.current || seq !== previewSeqRef.current) return;
            setGateStatus(`Could not open model: ${err instanceof Error ? err.message : String(err)}`);
            setGateBusy(false);
        }
    }, []);

    const onFileChange = useCallback(
        async (e: React.ChangeEvent<HTMLInputElement>) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const ab = await f.arrayBuffer();
            await ingestRawFile(f.name, ab);
        },
        [ingestRawFile],
    );

    const onSaveToLibrary = useCallback(async () => {
        if (!baked) return;
        const folder = categoryFolderForKind(baked.kind);
        const key = `${folder}/${slugifyModelName(rawName || baked.kind)}.glb`;
        setGateBusy(true);
        setGateStatus(`Saving ${key} to library...`);
        try {
            await saveGlbToCloudLibrary(key, baked.glb);
            setGateStatus(`Saved ${key} to library`);
            loadedOnceRef.current = true;
            void refreshCatalog(vaultPrefix);
        } catch (err) {
            setGateStatus(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setGateBusy(false);
        }
    }, [baked, rawName, refreshCatalog, vaultPrefix]);

    const filteredVaultItems = useMemo(() => {
        const q = vaultSearch.trim().toLowerCase();
        if (!q) return vaultItems;
        return vaultItems.filter((it) => it.key.toLowerCase().includes(q));
    }, [vaultItems, vaultSearch]);

    const armProceduralAsset = useCallback(
        (spec: {
            readonly id: string;
            readonly label: string;
            readonly kind: "vehicle" | "prop";
            readonly fixed?: boolean;
            readonly buoyant?: boolean;
            readonly build: () => KolmoAssetBundle;
        }) => {
            const bundle = spec.build();
            onArmAsset({
                id: spec.id,
                name: spec.label,
                bundle,
                kind: spec.kind,
                fixed: spec.fixed,
                buoyant: spec.buoyant,
            });
            onModeChange("spawn");
            onClose();
        },
        [onArmAsset, onModeChange, onClose],
    );

    const armBuiltinVehicle = useCallback(
        (preset: (typeof BUILTIN_VEHICLES)[number]) => {
            armProceduralAsset({
                id: preset.id,
                label: preset.label,
                kind: "vehicle",
                build: preset.build,
            });
        },
        [armProceduralAsset],
    );

    const equipProceduralHandheld = useCallback(
        (build: () => KolmoAssetBundle) => {
            const bundle = build();
            onEquipHeldBundle(bundle);
            if (world.has(HandheldSlotTrait)) {
                world.set(HandheldSlotTrait, { active: "toolgun" });
            }
            onClose();
        },
        [onEquipHeldBundle, world, onClose],
    );

    const armCloudEntry = useCallback(
        async (entry: CloudLibraryEntry, kind: "vehicle" | "prop") => {
            setVaultBusy(true);
            setVaultStatus(`Loading ${entry.key}...`);
            try {
                const res = await fetch(entry.resolvedUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const bytes = await res.arrayBuffer();
                let bundle: KolmoAssetBundle;
                if (kind === "vehicle") {
                    bundle = readKolmoBundle(await loadKhrGlb(bytes, assetMetadataOptions()));
                } else {
                    const loaded = await loadKhrGlb(bytes, assetMetadataOptions()).then(readKolmoBundle).catch(() => null);
                    if (loaded && loaded.bodies.length > 0) {
                        bundle = loaded;
                    } else {
                        if (loaded) disposeKhrBundle(loaded, { disposeTemplate: true });
                        const bakedRes = await bakeGateAssetGlb(bytes, { kind: "prop" });
                        bundle = bakedRes.bundle;
                        if (bakedRes.splitItems) {
                            for (const it of bakedRes.splitItems) {
                                if (it.bundle !== bundle) {
                                    disposeKhrBundle(it.bundle, { disposeTemplate: true });
                                }
                            }
                        }
                    }
                }
                const label = entry.key.split("/").pop()?.replace(/\.glb$/i, "") || entry.key;
                onArmAsset({
                    id: entry.key,
                    name: label,
                    src: entry.resolvedUrl,
                    bundle,
                    kind,
                });
                onModeChange("spawn");
                onClose();
            } catch (err) {
                setVaultStatus(`Load failed: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
                setVaultBusy(false);
            }
        },
        [onArmAsset, onModeChange, onClose],
    );

    const mountCloudCharacter = useCallback(
        async (entry: CloudLibraryEntry) => {
            setVaultBusy(true);
            setVaultStatus(`Loading character ${entry.key}...`);
            try {
                const res = await fetch(entry.resolvedUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const bytes = await res.arrayBuffer();
                const loaded = await loadKhrGlb(bytes, assetMetadataOptions()).then(readKolmoBundle).catch(() => null);
                let bundle: KolmoAssetBundle;
                if (loaded && discoverHumanoidBones(loaded.scene) !== null) {
                    bundle = loaded;
                } else {
                    if (loaded) disposeKhrBundle(loaded, { disposeTemplate: true });
                    bundle = (await bakeGateAssetGlb(bytes, { kind: "character" })).bundle;
                }
                onMountActorBundle(bundle);
                onClose();
            } catch (err) {
                setVaultStatus(`Character load failed: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
                setVaultBusy(false);
            }
        },
        [onMountActorBundle, onClose],
    );

    const editCloudInImporter = useCallback(
        async (entry: CloudLibraryEntry) => {
            setVaultBusy(true);
            try {
                const res = await fetch(entry.resolvedUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const bytes = await res.arrayBuffer();
                setTab("import");
                await ingestRawFile(entry.key.split("/").pop() || entry.key, bytes);
            } catch (err) {
                setVaultStatus(`Fetch failed: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
                setVaultBusy(false);
            }
        },
        [ingestRawFile],
    );

    const togglePersonPreset = useCallback((id: GarmentPresetId) => {
        setPersonPresets((prev) => {
            if (prev.includes(id)) return prev.filter((p) => p !== id);
            // Mutually exclusive lower-body presets
            if (id === "cargo-pants" || id === "denim-shorts") {
                return [...prev.filter((p) => p !== "cargo-pants" && p !== "denim-shorts"), id];
            }
            return [...prev, id];
        });
    }, []);

    const ingestCustomGarmentBuffer = useCallback(
        async (fileName: string, ab: ArrayBuffer) => {
            setPersonStatus(`Fitting ${fileName} (${customGarmentSlot})...`);
            try {
                // Preserve authored SI body-space scale and elevation instead of forcing minY=0 & Y=personHeightM
                const garmentBundle = readKolmoBundle(await loadKhrGlb(ab, assetMetadataOptions()));
                if (!mountedRef.current) {
                    disposeKhrBundle(garmentBundle, { disposeTemplate: true });
                    return;
                }
                liveGarmentsRef.current.add(garmentBundle);
                setCustomGarments((prev) => [
                    ...prev,
                    { name: fileName.replace(/\.glb$/i, ""), slot: customGarmentSlot, bundle: garmentBundle },
                ]);
                setPersonStatus(`Added ${fileName} (${customGarmentSlot})`);
            } catch (err) {
                setPersonStatus(`Garment load failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        },
        [customGarmentSlot],
    );

    const onPersonGarmentFileChange = useCallback(
        async (e: React.ChangeEvent<HTMLInputElement>) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const ab = await f.arrayBuffer();
            await ingestCustomGarmentBuffer(f.name, ab);
        },
        [ingestCustomGarmentBuffer],
    );

    const applyCompiledPersonAvatar = useCallback(() => {
        const layers: WardrobeLayerSpec[] = [];
        for (const pid of personPresets) {
            const meta = PERSON_OUTFIT_PRESETS.find((p) => p.id === pid);
            layers.push({
                preset: pid,
                slot: meta?.slot,
                colorHex: meta?.defaultColor,
            });
        }
        for (const cg of customGarments) {
            appliedGarmentsRef.current.add(cg.bundle);
            layers.push({
                slot: cg.slot,
                bundle: cg.bundle,
            });
        }
        const compiled = compilePersonBundle(
            {
                heightM: personHeightM,
                frameBlend: personFrameBlend,
                shoulderWidth: personShoulders,
                hipWidth: personHips,
                muscle: personMuscle,
                chestLeft: personChestLeft,
                chestRight: personLinkChestLR ? personChestLeft : personChestRight,
                linkChestLR: personLinkChestLR,
            },
            layers,
        );
        onMountActorBundle(compiled);
        setPersonStatus(`Applied ${personHeightM.toFixed(2)} m avatar (${layers.length} layers)`);
    }, [
        customGarments,
        onMountActorBundle,
        personChestLeft,
        personChestRight,
        personFrameBlend,
        personHeightM,
        personHips,
        personLinkChestLR,
        personMuscle,
        personPresets,
        personShoulders,
    ]);

    useEffect(() => {
        if (!open || typeof document === "undefined") return;
        document.documentElement.dataset.kolmoStudioOpen = "true";
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("kolmo:menu-state", { detail: { open: true } }));
        }
        const onWindowKey = (e: KeyboardEvent) => {
            if (e.code === "Escape") {
                e.preventDefault();
                e.stopImmediatePropagation();
                onClose();
            }
        };
        window.addEventListener("keydown", onWindowKey, true);
        return () => {
            delete document.documentElement.dataset.kolmoStudioOpen;
            if (typeof window !== "undefined") {
                const stillOpen = document.documentElement.dataset.kolmoMenuOpen === "true";
                window.dispatchEvent(new CustomEvent("kolmo:menu-state", { detail: { open: stillOpen } }));
            }
            window.removeEventListener("keydown", onWindowKey, true);
        };
    }, [open, onClose]);

    if (!open || typeof document === "undefined") return null;

    const vehicles = world.query(vehicleSimQuery);
    const props = world.query(assemblySimQuery);

    return (
        <div
            data-kolmo-hud="true"
            data-kolmo-studio="true"
            role="dialog"
            aria-modal="true"
            aria-label="Kolmo Studio"
            style={S_BACKDROP}
            onClick={(e) => {
                if (e.target === e.currentTarget) {
                    onClose();
                }
            }}
            onKeyDown={(e) => {
                if (e.code === "Escape") {
                    e.stopPropagation();
                    onClose();
                }
            }}
        >
            <div style={S_SHEET}>
            <div style={S_TOPBAR}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <span style={{ color: "#38bdf8", fontWeight: 700, letterSpacing: "0.04em" }}>
                        Kolmo Studio
                    </span>
                    <button
                        type="button"
                        style={tab === "catalog" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("catalog")}
                    >
                        Catalog
                    </button>
                    <button
                        type="button"
                        style={tab === "tools" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("tools")}
                    >
                        Build &amp; World ({vehicles.length + props.length})
                    </button>
                    <button
                        type="button"
                        style={tab === "import" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("import")}
                    >
                        Import .glb
                    </button>
                    <button
                        type="button"
                        style={tab === "person" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("person")}
                    >
                        Avatar
                    </button>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ color: "#94a3b8", fontSize: 11 }}>
                        <strong style={{ color: "#f59e0b" }}>
                            {mode === "c12" ? "Build" : mode.charAt(0).toUpperCase() + mode.slice(1)}
                        </strong>
                        {armedAsset ? ` · ${armedAsset.name}` : ""}
                    </span>
                    <button
                        type="button"
                        aria-label="Close Studio"
                        style={{ ...S_BTN, borderColor: "#f59e0b", color: "#fde68a", fontWeight: 700 }}
                        onClick={onClose}
                    >
                        Close
                    </button>
                </div>
            </div>

            <div style={{ flex: 1, overflow: "auto", padding: 14, WebkitOverflowScrolling: "touch", overscrollBehavior: "contain" }}>
                {tab === "catalog" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 1120 }}>
                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 8, fontWeight: 600 }}>
                                Garage Vehicles
                            </div>
                            <div
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
                                    gap: 8,
                                }}
                            >
                                {BUILTIN_VEHICLES.map((preset) => (
                                    <button
                                        key={preset.id}
                                        type="button"
                                        style={{
                                            ...S_BTN,
                                            display: "flex",
                                            flexDirection: "column",
                                            alignItems: "flex-start",
                                            gap: 3,
                                            padding: "9px 11px",
                                            textAlign: "left",
                                        }}
                                        onClick={() => armBuiltinVehicle(preset)}
                                    >
                                        <strong style={{ color: "#f8fafc", fontSize: 12 }}>{preset.label}</strong>
                                        <span style={{ color: "#64748b", fontSize: 10 }}>{preset.subtitle}</span>
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 8, fontWeight: 600 }}>
                                Aircraft &amp; VTOL (6 boardable craft)
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 8 }}>
                                {BUILTIN_AIRCRAFT_IDS.map((aid) => {
                                    const spec = AIRCRAFT_SPECS[aid];
                                    return (
                                        <button
                                            key={`air-${aid}`}
                                            type="button"
                                            style={{
                                                ...S_BTN,
                                                display: "flex",
                                                flexDirection: "column",
                                                alignItems: "flex-start",
                                                gap: 3,
                                                padding: "9px 11px",
                                                textAlign: "left",
                                            }}
                                            onClick={() =>
                                                armProceduralAsset({
                                                    id: `aircraft-${aid}`,
                                                    label: spec?.label ?? aid,
                                                    kind: "vehicle",
                                                    build: () => compileAircraftBundle(aid),
                                                })
                                            }
                                        >
                                            <strong style={{ color: "#f8fafc", fontSize: 12 }}>{spec?.label ?? aid}</strong>
                                            <span style={{ color: "#64748b", fontSize: 10 }}>Flight / VTOL KHR</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 8, fontWeight: 600 }}>
                                Watercraft (12 buoyant vessels)
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 8 }}>
                                {VESSEL_CATALOG.map((v) => (
                                    <button
                                        key={`vessel-${v.id}`}
                                        type="button"
                                        style={{
                                            ...S_BTN,
                                            display: "flex",
                                            flexDirection: "column",
                                            alignItems: "flex-start",
                                            gap: 3,
                                            padding: "9px 11px",
                                            textAlign: "left",
                                        }}
                                        onClick={() =>
                                            armProceduralAsset({
                                                id: `vessel-${v.id}`,
                                                label: v.label,
                                                kind: "vehicle",
                                                buoyant: true,
                                                build: () => compileVesselBundle(v.id),
                                            })
                                        }
                                    >
                                        <strong style={{ color: "#f8fafc", fontSize: 12 }}>{v.label}</strong>
                                        <span style={{ color: "#64748b", fontSize: 10 }}>Buoyant Hydrostatic KHR</span>
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 8, fontWeight: 600 }}>
                                C12 Buildings (6) &amp; Diegetic Screens (12)
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(195px, 1fr))", gap: 8 }}>
                                {HOUSE_PRESET_RECIPES.map((h) => (
                                    <button
                                        key={`house-${h.id}`}
                                        type="button"
                                        style={{
                                            ...S_BTN,
                                            display: "flex",
                                            flexDirection: "column",
                                            alignItems: "flex-start",
                                            gap: 3,
                                            padding: "9px 11px",
                                            textAlign: "left",
                                        }}
                                        onClick={() =>
                                            armProceduralAsset({
                                                id: `building-${h.id}`,
                                                label: h.name,
                                                kind: "prop",
                                                fixed: true,
                                                build: () => compileBuildingBundle(h.id),
                                            })
                                        }
                                    >
                                        <strong style={{ color: "#f8fafc", fontSize: 12 }}>{h.name}</strong>
                                        <span style={{ color: "#64748b", fontSize: 10 }}>C12 Interior + Hinged Doors</span>
                                    </button>
                                ))}
                                {SCREEN_ARCHETYPE_IDS.map((sid) => (
                                    <button
                                        key={`screen-${sid}`}
                                        type="button"
                                        style={{
                                            ...S_BTN,
                                            display: "flex",
                                            flexDirection: "column",
                                            alignItems: "flex-start",
                                            gap: 3,
                                            padding: "9px 11px",
                                            textAlign: "left",
                                        }}
                                        onClick={() =>
                                            armProceduralAsset({
                                                id: `screen-${sid}`,
                                                label: SCREEN_LABELS[sid].label,
                                                kind: "prop",
                                                fixed: FIXED_SCREEN_IDS.has(sid),
                                                build: () => compileScreenBundle(sid),
                                            })
                                        }
                                    >
                                        <strong style={{ color: "#38bdf8", fontSize: 12 }}>{SCREEN_LABELS[sid].label}</strong>
                                        <span style={{ color: "#64748b", fontSize: 10 }}>{SCREEN_LABELS[sid].subtitle}</span>
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 8, fontWeight: 600 }}>
                                Firearms (7) &amp; Blades (13)
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(185px, 1fr))", gap: 8 }}>
                                {BUILTIN_ARMORY_IDS.map((wid) => {
                                    const wSpec = WEAPON_ARCHETYPES[wid];
                                    return (
                                        <div
                                            key={`armory-${wid}`}
                                            style={{
                                                ...S_BTN,
                                                display: "flex",
                                                alignItems: "center",
                                                justifyContent: "space-between",
                                                gap: 6,
                                                padding: "8px 10px",
                                            }}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    world.set(HandheldSlotTrait, { active: "firearm", armory: wid });
                                                    onClose();
                                                }}
                                                style={{
                                                    background: "transparent",
                                                    border: "none",
                                                    padding: 0,
                                                    color: "inherit",
                                                    font: "inherit",
                                                    textAlign: "left",
                                                    cursor: "pointer",
                                                    flex: 1,
                                                }}
                                            >
                                                <strong style={{ display: "block", color: "#f59e0b", fontSize: 12 }}>{wSpec.name}</strong>
                                                <span style={{ color: "#64748b", fontSize: 10 }}>{wSpec.caliberLabel} · Equip</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    armProceduralAsset({
                                                        id: `armory-${wid}`,
                                                        label: wSpec.name,
                                                        kind: "prop",
                                                        build: () => compileArmoryWeaponBundle(wid),
                                                    })
                                                }
                                                style={{ ...S_BTN, minHeight: 28, padding: "3px 8px", fontSize: 10 }}
                                            >
                                                Prop
                                            </button>
                                        </div>
                                    );
                                })}
                                {MELEE_PRESETS.map((mp) => (
                                    <div
                                        key={`melee-${mp.id}`}
                                        style={{
                                            ...S_BTN,
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "space-between",
                                            gap: 6,
                                            padding: "8px 10px",
                                        }}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => equipProceduralHandheld(() => compileMeleeBundle(mp.id))}
                                            style={{
                                                background: "transparent",
                                                border: "none",
                                                padding: 0,
                                                color: "inherit",
                                                font: "inherit",
                                                textAlign: "left",
                                                cursor: "pointer",
                                                flex: 1,
                                            }}
                                        >
                                            <strong style={{ display: "block", color: "#e2e8f0", fontSize: 12 }}>{mp.label}</strong>
                                            <span style={{ color: "#64748b", fontSize: 10 }}>{mp.handedness} Blade · Equip</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                armProceduralAsset({
                                                    id: `melee-${mp.id}`,
                                                    label: mp.label,
                                                    kind: "prop",
                                                    build: () => compileMeleeBundle(mp.id),
                                                })
                                            }
                                            style={{ ...S_BTN, minHeight: 28, padding: "3px 8px", fontSize: 10 }}
                                        >
                                            Prop
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>

                        <div>
                            <div
                                style={{
                                    display: "flex",
                                    flexWrap: "wrap",
                                    gap: 8,
                                    alignItems: "center",
                                    marginBottom: 8,
                                }}
                            >
                                <span style={{ color: "#94a3b8", fontWeight: 600 }}>Cloud Library</span>
                                <button
                                    type="button"
                                    style={vaultPrefix === "" ? S_BTN_ACTIVE : S_BTN}
                                    onClick={() => {
                                        setVaultPrefix("");
                                        void refreshCatalog("");
                                    }}
                                >
                                    All
                                </button>
                                {vaultFolders.map((folder) => {
                                    const cleanFolder = folder.replace(/\/$/, "");
                                    return (
                                        <button
                                            key={folder}
                                            type="button"
                                            style={vaultPrefix === folder ? S_BTN_ACTIVE : S_BTN}
                                            onClick={() => {
                                                setVaultPrefix(folder);
                                                void refreshCatalog(folder);
                                            }}
                                        >
                                            {cleanFolder.charAt(0).toUpperCase() + cleanFolder.slice(1)}
                                        </button>
                                    );
                                })}
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => void refreshCatalog()}
                                    disabled={vaultBusy}
                                >
                                    {vaultBusy ? "Loading…" : "Refresh"}
                                </button>
                                <input
                                    type="text"
                                    placeholder="Search models…"
                                    value={vaultSearch}
                                    onChange={(e) => setVaultSearch(e.target.value)}
                                    style={{ ...S_INPUT, flex: 1, minWidth: 160 }}
                                />
                                <span style={{ color: "#38bdf8" }}>{vaultStatus}</span>
                            </div>

                            <div
                                style={{
                                    border: "1px solid oklch(0.26 0.02 250)",
                                    borderRadius: 6,
                                    maxHeight: "48vh",
                                    overflow: "auto",
                                }}
                            >
                                {filteredVaultItems.map((entry) => (
                                    <div
                                        key={entry.key}
                                        style={{
                                            display: "flex",
                                            flexWrap: "wrap",
                                            alignItems: "center",
                                            justifyContent: "space-between",
                                            gap: 8,
                                            padding: "8px 12px",
                                            borderBottom: "1px solid oklch(0.20 0.015 250)",
                                        }}
                                    >
                                        <div style={{ wordBreak: "break-all" }}>
                                            <strong style={{ color: "#f1f5f9" }}>{entry.key}</strong>
                                            {entry.size ? (
                                                <span style={{ color: "#64748b", marginLeft: 10 }}>
                                                    {(entry.size / 1024).toFixed(1)} KB
                                                </span>
                                            ) : null}
                                        </div>
                                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                            <button
                                                type="button"
                                                style={S_BTN_ACTIVE}
                                                onClick={() => void armCloudEntry(entry, "vehicle")}
                                            >
                                                Vehicle
                                            </button>
                                            <button
                                                type="button"
                                                style={S_BTN}
                                                onClick={() => void armCloudEntry(entry, "prop")}
                                            >
                                                Prop
                                            </button>
                                            <button
                                                type="button"
                                                style={S_BTN}
                                                onClick={() => void mountCloudCharacter(entry)}
                                            >
                                                Avatar
                                            </button>
                                            <button
                                                type="button"
                                                style={S_BTN}
                                                onClick={() => void editCloudInImporter(entry)}
                                            >
                                                Import
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                ) : null}

                {tab === "import" ? (
                    <div
                        style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))",
                            gap: 20,
                            maxWidth: 1120,
                        }}
                    >
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            <GatePreviewCanvas
                                preview={preview}
                                gateKind={gateKind}
                                rotDeg={rotDeg}
                                sizeAxis={sizeAxis}
                                targetMetres={targetMetres}
                                stampedScreen={stampedScreen}
                                onStampScreen={setStampedScreen}
                            />
                            <div style={{ color: "#94a3b8", fontSize: 11 }}>
                                Blue arrow points forward · Tap any flat face to stamp Socket_Screen
                                {stampedScreen
                                    ? ` (${stampedScreen.screenSizeM[0].toFixed(3)}×${stampedScreen.screenSizeM[1].toFixed(3)} m)`
                                    : autoStampScreen
                                      ? " (auto BVH)"
                                      : ""}
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                <button
                                    type="button"
                                    onClick={() => setAutoStampScreen((v) => !v)}
                                    style={{
                                        ...(autoStampScreen ? S_BTN_ACTIVE : S_BTN),
                                        flex: 1,
                                        fontSize: 11,
                                        padding: "6px 8px",
                                    }}
                                >
                                    {autoStampScreen ? "Auto-detect screen: On" : "Auto-detect screen"}
                                </button>
                                {stampedScreen ? (
                                    <button
                                        type="button"
                                        onClick={() => setStampedScreen(null)}
                                        style={{ ...S_BTN, fontSize: 11, padding: "6px 8px", color: "#fca5a5" }}
                                    >
                                        Clear screen
                                    </button>
                                ) : null}
                            </div>
                            <label
                                style={{
                                    ...S_BTN,
                                    display: "block",
                                    textAlign: "center",
                                    padding: "10px",
                                    borderStyle: "dashed",
                                    borderColor: "#38bdf8",
                                    color: "#38bdf8",
                                }}
                            >
                                Choose .glb model file
                                <input
                                    type="file"
                                    accept=".glb,model/gltf-binary"
                                    onChange={onFileChange}
                                    style={{ display: "none" }}
                                />
                            </label>
                        </div>

                        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 10 }}>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>Model name</span>
                                    <input
                                        type="text"
                                        placeholder="my_model"
                                        value={rawName}
                                        onChange={(e) => setRawName(e.target.value)}
                                        style={S_INPUT}
                                    />
                                </label>
                                <div>
                                    <div style={{ color: "#94a3b8", marginBottom: 4 }}>Category</div>
                                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                        {GATE_KINDS.map((k) => (
                                            <button
                                                key={k}
                                                type="button"
                                                style={gateKind === k ? S_BTN_ACTIVE : S_BTN}
                                                onClick={() => selectGateKind(k)}
                                            >
                                                {k.charAt(0).toUpperCase() + k.slice(1)}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                                <span style={{ color: "#94a3b8", marginRight: 4 }}>Orientation:</span>
                                <button type="button" style={S_BTN} onClick={() => setRotDeg([0, 0, 0])}>
                                    Reset
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([rotDeg[0], (rotDeg[1] + 90) % 360, rotDeg[2]])}
                                >
                                    Turn 90°
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([rotDeg[0], (rotDeg[1] + 180) % 360, rotDeg[2]])}
                                >
                                    Turn 180°
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([(rotDeg[0] - 90) % 360, rotDeg[1], rotDeg[2]])}
                                >
                                    Tilt −90°
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([(rotDeg[0] + 90) % 360, rotDeg[1], rotDeg[2]])}
                                >
                                    Tilt +90°
                                </button>
                            </div>

                            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>Fit by</span>
                                    <select
                                        value={sizeAxis}
                                        onChange={(e) => setSizeAxis(e.target.value as GateSizeAxis)}
                                        style={S_INPUT}
                                    >
                                        <option value="span">Overall size</option>
                                        <option value="x">Width (X)</option>
                                        <option value="y">Height (Y)</option>
                                        <option value="z">Length (Z)</option>
                                    </select>
                                </label>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>Size (m)</span>
                                    <input
                                        type="number"
                                        step={0.05}
                                        min={0.02}
                                        value={targetMetres}
                                        onChange={(e) => setTargetMetres(Math.max(0.02, Number(e.target.value) || 1))}
                                        style={S_INPUT}
                                    />
                                </label>
                                {gateKind === "vehicle" ? (
                                    <>
                                        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                            <span style={{ color: "#94a3b8" }}>Mass (kg)</span>
                                            <input
                                                type="number"
                                                step={50}
                                                value={massKg}
                                                onChange={(e) => setMassKg(Math.max(200, Number(e.target.value) || 1320))}
                                                style={S_INPUT}
                                            />
                                        </label>
                                        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                            <span style={{ color: "#94a3b8" }}>Power (hp)</span>
                                            <input
                                                type="number"
                                                step={10}
                                                value={engineHp}
                                                onChange={(e) => setEngineHp(Math.max(60, Number(e.target.value) || 240))}
                                                style={S_INPUT}
                                            />
                                        </label>
                                    </>
                                ) : null}
                            </div>

                            <div style={{ color: "#38bdf8", minHeight: 18 }}>{gateStatus}</div>

                            {baked ? (
                                <div
                                    style={{
                                        border: "1px solid oklch(0.32 0.04 235)",
                                        background: "oklch(0.15 0.015 250)",
                                        padding: 12,
                                        borderRadius: 6,
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: 10,
                                    }}
                                >
                                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                        <button
                                            type="button"
                                            style={S_BTN_ACTIVE}
                                            onClick={() => {
                                                handedOffBundlesRef.current.add(baked.bundle);
                                                onArmAsset({
                                                    id: `imported-${rawName || baked.kind}-${Date.now()}`,
                                                    name: rawName || baked.kind,
                                                    bundle: baked.bundle,
                                                    kind: baked.kind === "vehicle" ? "vehicle" : "prop",
                                                    fixed: baked.kind === "building",
                                                });
                                                onModeChange("spawn");
                                                onClose();
                                            }}
                                        >
                                            Arm in Toolgun
                                        </button>
                                        {baked.kind === "character" ? (
                                            <button
                                                type="button"
                                                style={S_BTN_ACTIVE}
                                                onClick={() => {
                                                    handedOffBundlesRef.current.add(baked.bundle);
                                                    onMountActorBundle(baked.bundle);
                                                    onClose();
                                                }}
                                            >
                                                Use as Avatar
                                            </button>
                                        ) : null}
                                        {baked.kind === "handheld" ? (
                                            <button
                                                type="button"
                                                style={S_BTN_ACTIVE}
                                                onClick={() => {
                                                    handedOffBundlesRef.current.add(baked.bundle);
                                                    onEquipHeldBundle(baked.bundle);
                                                    onClose();
                                                }}
                                            >
                                                Equip in Hand
                                            </button>
                                        ) : null}
                                        <button
                                            type="button"
                                            style={S_BTN}
                                            onClick={() => void onSaveToLibrary()}
                                            disabled={gateBusy}
                                        >
                                            Save to Library
                                        </button>
                                        <button
                                            type="button"
                                            style={S_BTN}
                                            onClick={() => {
                                                const filename = `${slugifyModelName(rawName || baked.kind)}.glb`;
                                                const blob = new Blob([baked.glb], { type: "model/gltf-binary" });
                                                const objUrl = URL.createObjectURL(blob);
                                                const a = document.createElement("a");
                                                a.href = objUrl;
                                                a.download = filename;
                                                document.body.appendChild(a);
                                                a.click();
                                                a.remove();
                                                setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
                                            }}
                                        >
                                            Download .glb
                                        </button>
                                    </div>

                                    {baked.splitItems && baked.splitItems.length > 1 ? (
                                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                            {baked.splitItems.map((it, idx) => (
                                                <button
                                                    key={it.name}
                                                    type="button"
                                                    style={S_BTN}
                                                    onClick={() => {
                                                        handedOffBundlesRef.current.add(it.bundle);
                                                        onArmAsset({
                                                            id: `part-${it.name}-${Date.now()}`,
                                                            name: it.name,
                                                            bundle: it.bundle,
                                                            kind: "prop",
                                                        });
                                                        onModeChange("spawn");
                                                        onClose();
                                                    }}
                                                >
                                                    Part #{idx + 1}: {it.name}
                                                </button>
                                            ))}
                                        </div>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>
                    </div>
                ) : null}

                {tab === "tools" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 1120 }}>
                        <C12LayoutEditor />
                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 6, fontWeight: 600 }}>Toolgun Mode</div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                {TOOLGUN_MODES.filter(m => m !== "terrain" || worldEdits).map((m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        style={mode === m ? S_BTN_ACTIVE : S_BTN}
                                        onClick={() => onModeChange(m)}
                                    >
                                        {m === "c12" ? "Build C12" : m.charAt(0).toUpperCase() + m.slice(1)}
                                    </button>
                                ))}
                                <button type="button" style={S_BTN} onClick={onClearWorldSpawns}>
                                    Clear Spawns
                                </button>
                                <button type="button" style={S_BTN} onClick={() => onMountActorBundle(null)}>
                                    Reset Avatar
                                </button>
                            </div>
                        </div>

                        {mode === "terrain" && worldEdits && <div>
                            <p>Click to dig. Shift-click to raise. Each stroke moves the ground up to 1.5 m within a 14 m radius.</p>
                            <button type="button" style={S_BTN} onClick={worldEdits.undoTerrain}>Undo terrain</button>
                            <button type="button" style={S_BTN} onClick={worldEdits.redoTerrain}>Redo terrain</button>
                            <button type="button" style={S_BTN} onClick={() => {
                                const a = document.createElement("a");
                                a.href = URL.createObjectURL(new Blob([JSON.stringify(worldEdits.snapshot())], { type: "application/json" }));
                                a.download = worldEdits.key + ".json";
                                a.click();
                                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                            }}>Save world edits</button>
                        </div>}
                        {mode === "c12" ? (
                            <div>
                                <div style={{ color: "#94a3b8", marginBottom: 6 }}>
                                    Building Piece (Yaw: {yawStep * 30}°)
                                </div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                    {C12_KINDS.map((p) => (
                                        <button
                                            key={p}
                                            type="button"
                                            style={c12Piece === p ? S_BTN_ACTIVE : S_BTN}
                                            onClick={() => onC12PieceChange(p)}
                                        >
                                            {C12_LABELS[p]}
                                        </button>
                                    ))}
                                    <button
                                        type="button"
                                        style={S_BTN}
                                        onClick={() => onYawStepChange((yawStep + 1) % 12)}
                                    >
                                        Rotate +30°
                                    </button>
                                </div>
                            </div>
                        ) : null}

                        {mode === "suika" ? (
                            <div>
                                <div style={{ color: "#94a3b8", marginBottom: 6 }}>Suika Boulder Tier</div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                    {DEFAULT_SUIKA_TIERS.map((t) => (
                                        <button
                                            key={t.tier}
                                            type="button"
                                            style={suikaTier === t.tier ? S_BTN_ACTIVE : S_BTN}
                                            onClick={() => onSuikaTierChange(t.tier)}
                                        >
                                            T{t.tier} {t.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ) : null}

                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 6, fontWeight: 600 }}>
                                Active Scene Objects ({vehicles.length} vehicles · {props.length} props)
                            </div>
                            <div
                                style={{
                                    border: "1px solid oklch(0.26 0.02 250)",
                                    borderRadius: 6,
                                    maxHeight: "42vh",
                                    overflow: "auto",
                                }}
                            >
                                {vehicles.map((ve) => {
                                    const vt = ve.get(VehicleTrait);
                                    const tf = ve.get(TransformTrait);
                                    const vel = ve.get(VelocityTrait);
                                    if (!vt || !tf) return null;
                                    return (
                                        <div
                                            key={`veh-${vt.id}`}
                                            style={{
                                                display: "flex",
                                                flexWrap: "wrap",
                                                justifyContent: "space-between",
                                                alignItems: "center",
                                                gap: 8,
                                                padding: "8px 10px",
                                                borderBottom: "1px solid oklch(0.20 0.015 250)",
                                            }}
                                        >
                                            <span>
                                                <strong style={{ color: "#38bdf8" }}>{vt.label}</strong>{" "}
                                                ({tf.x.toFixed(1)}, {tf.y.toFixed(1)}, {tf.z.toFixed(1)}) ·{" "}
                                                {Math.round(vel?.speedKmh ?? 0)} km/h
                                            </span>
                                            <div style={{ display: "flex", gap: 6 }}>
                                                <button
                                                    type="button"
                                                    style={S_BTN}
                                                    onClick={() => {
                                                        const actor = world.queryFirst(ActorTrait);
                                                        if (actor) {
                                                            kolmoActions(world).boardVehicle(undefined, actor, ve);
                                                        }
                                                        onClose();
                                                    }}
                                                >
                                                    Drive
                                                </button>
                                                <button
                                                    type="button"
                                                    style={S_BTN}
                                                    onClick={() => kolmoActions(world).toggleVehicleHeadlights(ve)}
                                                >
                                                    Lights
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                                {props.map((pe) => {
                                    const at = pe.get(AssemblyTrait);
                                    const tf = pe.get(TransformTrait);
                                    if (!at || !tf) return null;
                                    return (
                                        <div
                                            key={`prop-${at.id}`}
                                            style={{
                                                display: "flex",
                                                justifyContent: "space-between",
                                                alignItems: "center",
                                                padding: "8px 10px",
                                                borderBottom: "1px solid oklch(0.20 0.015 250)",
                                            }}
                                        >
                                            <span>
                                                <strong style={{ color: "#cbd5e1" }}>{at.id}</strong>{" "}
                                                ({tf.x.toFixed(1)}, {tf.y.toFixed(1)}, {tf.z.toFixed(1)})
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                ) : null}

                {tab === "person" ? (
                    <div
                        style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 960 }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                            e.preventDefault();
                            const f = e.dataTransfer?.files?.[0];
                            if (!f) return;
                            void f.arrayBuffer().then((ab) => ingestCustomGarmentBuffer(f.name, ab));
                        }}
                    >
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12 }}>
                            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span style={{ color: "#94a3b8" }}>Stature: {personHeightM.toFixed(2)} m</span>
                                <input
                                    type="range"
                                    min={0.6}
                                    max={2.4}
                                    step={0.01}
                                    value={personHeightM}
                                    onChange={(e) => setPersonHeightM(Number(e.target.value))}
                                />
                            </label>
                            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span style={{ color: "#94a3b8" }}>Frame blend: {personFrameBlend.toFixed(2)}</span>
                                <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.02}
                                    value={personFrameBlend}
                                    onChange={(e) => setPersonFrameBlend(Number(e.target.value))}
                                />
                            </label>
                            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span style={{ color: "#94a3b8" }}>Shoulders: {personShoulders.toFixed(2)}×</span>
                                <input
                                    type="range"
                                    min={0.75}
                                    max={1.35}
                                    step={0.02}
                                    value={personShoulders}
                                    onChange={(e) => setPersonShoulders(Number(e.target.value))}
                                />
                            </label>
                            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span style={{ color: "#94a3b8" }}>Hips: {personHips.toFixed(2)}×</span>
                                <input
                                    type="range"
                                    min={0.75}
                                    max={1.35}
                                    step={0.02}
                                    value={personHips}
                                    onChange={(e) => setPersonHips(Number(e.target.value))}
                                />
                            </label>
                            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span style={{ color: "#94a3b8" }}>Muscle: {personMuscle.toFixed(2)}×</span>
                                <input
                                    type="range"
                                    min={0.75}
                                    max={1.5}
                                    step={0.02}
                                    value={personMuscle}
                                    onChange={(e) => setPersonMuscle(Number(e.target.value))}
                                />
                            </label>
                            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span style={{ color: "#94a3b8" }}>
                                    Chest L: {personChestLeft.toFixed(2)}
                                </span>
                                <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.02}
                                    value={personChestLeft}
                                    onChange={(e) => {
                                        const v = Number(e.target.value);
                                        setPersonChestLeft(v);
                                        if (personLinkChestLR) setPersonChestRight(v);
                                    }}
                                />
                            </label>
                            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                <span style={{ color: "#94a3b8" }}>
                                    Chest R: {(personLinkChestLR ? personChestLeft : personChestRight).toFixed(2)}
                                </span>
                                <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.02}
                                    value={personLinkChestLR ? personChestLeft : personChestRight}
                                    onChange={(e) => {
                                        const v = Number(e.target.value);
                                        setPersonLinkChestLR(false);
                                        setPersonChestRight(v);
                                    }}
                                />
                            </label>
                            <div style={{ display: "flex", alignItems: "flex-end" }}>
                                <button
                                    type="button"
                                    style={personLinkChestLR ? S_BTN_ACTIVE : S_BTN}
                                    onClick={() => {
                                        const next = !personLinkChestLR;
                                        setPersonLinkChestLR(next);
                                        if (next) setPersonChestRight(personChestLeft);
                                    }}
                                >
                                    {personLinkChestLR ? "Link Chest L/R: On" : "Link Chest L/R: Off"}
                                </button>
                            </div>
                        </div>

                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 6, fontWeight: 600 }}>Outfit Layers</div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                {PERSON_OUTFIT_PRESETS.map((p) => (
                                    <button
                                        key={p.id}
                                        type="button"
                                        style={personPresets.includes(p.id) ? S_BTN_ACTIVE : S_BTN}
                                        onClick={() => togglePersonPreset(p.id)}
                                    >
                                        {p.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                            <span style={{ color: "#94a3b8" }}>Fit .glb garment:</span>
                            <select
                                value={customGarmentSlot}
                                onChange={(e) => setCustomGarmentSlot(e.target.value as GarmentSlot)}
                                style={S_INPUT}
                            >
                                {PERSON_GARMENT_SLOTS.map((slot) => (
                                    <option key={slot} value={slot}>
                                        {slot.charAt(0).toUpperCase() + slot.slice(1)}
                                    </option>
                                ))}
                            </select>
                            <label style={{ ...S_BTN, borderStyle: "dashed", borderColor: "#38bdf8", color: "#38bdf8" }}>
                                Load garment .glb
                                <input
                                    type="file"
                                    accept=".glb,model/gltf-binary"
                                    onChange={onPersonGarmentFileChange}
                                    style={{ display: "none" }}
                                />
                            </label>
                            {customGarments.map((cg, idx) => (
                                <button
                                    key={`${cg.name}-${idx}`}
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => {
                                        liveGarmentsRef.current.delete(cg.bundle);
                                        queueMicrotask(() => disposeGarmentBundle(cg.bundle));
                                        setCustomGarments((prev) => prev.filter((_, i) => i !== idx));
                                    }}
                                >
                                    ✕ {cg.name} ({cg.slot})
                                </button>
                            ))}
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                            <button type="button" style={S_BTN_ACTIVE} onClick={applyCompiledPersonAvatar}>
                                Apply Avatar
                            </button>
                            <button
                                type="button"
                                style={S_BTN}
                                onClick={() => {
                                    onMountActorBundle(null);
                                    setPersonStatus("Reset to scene default avatar");
                                }}
                            >
                                Reset Avatar
                            </button>
                            <span style={{ color: "#38bdf8" }}>{personStatus}</span>
                        </div>
                    </div>
                ) : null}
            </div>
            </div>
        </div>
    );
}
