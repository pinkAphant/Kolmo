import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { DEFAULT_VAULT_URL, createAssetVault, type VaultAssetEntry } from "@khr3/assets";
import { loadKhrGlb, type KhrAssetBundle } from "@khr3/core";
import type { World } from "koota";
import { rigPlayableVehicleGlb } from "./autoRigCar.ts";
import {
    CAR_RECIPE_PRESETS,
    GENE_WORD,
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
} from "./cars/index.ts";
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
    loadRawGatePreview,
    type GateAssetKind,
    type GateBakeResult,
    type GateSizeAxis,
    type RawGatePreview,
} from "./gate.ts";
import { DEFAULT_SUIKA_TIERS } from "./suika.tsx";
import type { KolmoArmedAsset, ToolgunMode } from "./Toolgun.tsx";
import type { KolmoC12PieceKind } from "./world.ts";

const PRIMARY_CLOUD_ORIGIN = "https://kolmo.optimuspi.workers.dev";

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
    readonly build: () => KhrAssetBundle;
}> = [
    {
        id: "preset-group-b-rally",
        label: CAR_RECIPE_PRESETS["group-b-rally"].label,
        subtitle: "AWD Rally Coupe",
        build: () => compileKolmogorovRecipeBundle("group-b-rally"),
    },
    {
        id: "preset-ae86-coupe",
        label: CAR_RECIPE_PRESETS["ae86-coupe"].label,
        subtitle: "RWD Drift Coupe",
        build: () => compileKolmogorovRecipeBundle("ae86-coupe"),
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
        build: () => compileKolmogorovCarBundle(3 * GENE_WORD + 0x3e91a4c2, { tuneByte: 0x42 }),
    },
    {
        id: "preset-spacecraft",
        label: "Orbital Shuttle",
        subtitle: "6-DOF Thruster Craft",
        build: () => compileKolmogorovSpacecraftBundle(0x5281c404),
    },
];

const GATE_KINDS: readonly GateAssetKind[] = ["vehicle", "character", "handheld", "building", "prop", "junk"];
const TOOLGUN_MODES: readonly ToolgunMode[] = ["spawn", "c12", "suika", "shatter", "decal", "inspect"];

export interface ToolgunStudioProps {
    readonly open: boolean;
    readonly onClose: () => void;
    readonly world: World;
    readonly mode: ToolgunMode;
    readonly onModeChange: (mode: ToolgunMode) => void;
    readonly armedAsset: KolmoArmedAsset | null;
    readonly onArmAsset: (asset: KolmoArmedAsset) => void;
    readonly onMountActorBundle: (bundle: KhrAssetBundle | null) => void;
    readonly onEquipHeldBundle: (bundle: KhrAssetBundle | null) => void;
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
    zIndex: 90,
    background: "oklch(0.11 0.012 255 / 0.86)",
    backdropFilter: "blur(6px)",
    color: "#e2e8f0",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontSize: 12,
    display: "flex",
    flexDirection: "column",
    pointerEvents: "auto",
    userSelect: "none",
};

const S_TOPBAR: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "10px 16px",
    borderBottom: "1px solid oklch(0.28 0.02 250)",
    background: "oklch(0.14 0.015 255)",
};

const S_BTN: React.CSSProperties = {
    background: "oklch(0.20 0.02 252)",
    color: "#e2e8f0",
    border: "1px solid oklch(0.34 0.025 250)",
    borderRadius: 3,
    padding: "5px 10px",
    fontFamily: "inherit",
    fontSize: 11,
    cursor: "pointer",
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
    borderRadius: 3,
    padding: "5px 8px",
    fontFamily: "inherit",
    fontSize: 12,
};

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

async function fetchLibraryTree(prefix: string): Promise<{
    readonly folders: readonly string[];
    readonly items: readonly CloudLibraryEntry[];
}> {
    const cleanPfx = prefix.trim().replace(/^\/+/, "");
    const qs = cleanPfx ? `?prefix=${encodeURIComponent(cleanPfx)}` : "";
    const endpoints: Array<{ treeUrl: string; assetOrigin: string }> = [];

    if (typeof window !== "undefined" && window.location?.origin) {
        endpoints.push({
            treeUrl: `${window.location.origin}/api/assets/tree${qs}`,
            assetOrigin: window.location.origin,
        });
    }
    endpoints.push({
        treeUrl: `${PRIMARY_CLOUD_ORIGIN}/api/assets/tree${qs}`,
        assetOrigin: PRIMARY_CLOUD_ORIGIN,
    });

    for (const ep of endpoints) {
        try {
            const res = await fetch(ep.treeUrl, { headers: { Accept: "application/json" } });
            if (!res.ok) continue;
            const ct = res.headers.get("content-type") ?? "";
            if (!ct.includes("json")) continue;
            const data = (await res.json()) as {
                folders?: readonly string[];
                items?: ReadonlyArray<VaultAssetEntry & { url?: string }>;
            };
            if (!Array.isArray(data.items)) continue;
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
                            : `${ep.assetOrigin}${it.url?.startsWith("/") ? it.url : `/assets/${it.key}`}`,
                }));
            return { folders: Array.isArray(data.folders) ? data.folders : [], items };
        } catch {
            // Fall through to next cloud endpoint
        }
    }

    const fallbackClient = createAssetVault(DEFAULT_VAULT_URL);
    const tree = await fallbackClient.listPrefix(cleanPfx);
    const items: CloudLibraryEntry[] = tree.items
        .filter((it) => /\.glb$/i.test(it.key))
        .map((it) => ({
            ...it,
            resolvedUrl: fallbackClient.url(it.key),
        }));
    return { folders: tree.folders, items };
}

async function saveGlbToCloudLibrary(key: string, glb: ArrayBuffer): Promise<string> {
    const cleanKey = key.replace(/^\/+/, "");
    const origins: string[] = [];
    if (typeof window !== "undefined" && window.location?.origin) {
        origins.push(window.location.origin);
    }
    if (!origins.includes(PRIMARY_CLOUD_ORIGIN)) {
        origins.push(PRIMARY_CLOUD_ORIGIN);
    }

    let lastError = "Cloud library unavailable";
    for (const origin of origins) {
        try {
            const res = await fetch(`${origin}/api/assets/${cleanKey}`, {
                method: "PUT",
                headers: { "Content-Type": "model/gltf-binary" },
                body: glb,
            });
            if (res.ok) {
                const ct = res.headers.get("content-type") ?? "";
                if (ct.includes("json")) {
                    return `${origin}/assets/${cleanKey}`;
                }
            } else {
                lastError = `HTTP ${res.status}`;
            }
        } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
        }
    }
    throw new Error(lastError);
}

function GatePreviewCanvas({
    preview,
    rotDeg,
    sizeAxis,
    targetMetres,
}: {
    readonly preview: RawGatePreview | null;
    readonly rotDeg: readonly [number, number, number];
    readonly sizeAxis: GateSizeAxis;
    readonly targetMetres: number;
}): React.JSX.Element {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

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
        const holder = new THREE.Group();
        scene.add(holder);

        if (preview) {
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
                clone.updateMatrixWorld(true);
                const scaledBox = new THREE.Box3().setFromObject(clone);
                const center = scaledBox.getCenter(new THREE.Vector3());
                clone.position.set(-center.x, -scaledBox.min.y, -center.z);
                holder.add(clone);

                const fitSpan = Math.max(1.2, Math.max(sz.x, sz.y, sz.z) * s);
                cam.position.set(fitSpan * 1.15, fitSpan * 0.85, fitSpan * 1.35);
                cam.lookAt(0, (scaledBox.max.y - scaledBox.min.y) * 0.42, 0);
            }
        } else {
            cam.position.set(2.6, 1.9, 3.1);
            cam.lookAt(0, 0.6, 0);
        }

        renderer.render(scene, cam);
        return () => {
            renderer?.dispose();
        };
    }, [preview, rotDeg, sizeAxis, targetMetres]);

    return (
        <canvas
            ref={canvasRef}
            width={300}
            height={220}
            style={{
                width: 300,
                height: 220,
                border: "1px solid oklch(0.28 0.02 250)",
                borderRadius: 3,
                background: "#0b0f17",
            }}
        />
    );
}

export default function ToolgunStudio({
    open,
    onClose,
    world,
    mode,
    onModeChange,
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
    const [tab, setTab] = useState<"catalog" | "import" | "tools">("catalog");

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

    // Cloud Catalog state
    const [vaultPrefix, setVaultPrefix] = useState<string>("");
    const [vaultSearch, setVaultSearch] = useState<string>("");
    const [vaultFolders, setVaultFolders] = useState<readonly string[]>([]);
    const [vaultItems, setVaultItems] = useState<readonly CloudLibraryEntry[]>([]);
    const [vaultBusy, setVaultBusy] = useState<boolean>(false);
    const [vaultStatus, setVaultStatus] = useState<string>("");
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
        })
            .then((res) => {
                if (cancelled || seq !== bakeSeqRef.current) return;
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
    }, [rawBytes, gateKind, rotDeg, sizeAxis, targetMetres, massKg, engineHp]);

    const ingestRawFile = useCallback(async (name: string, bytes: ArrayBuffer) => {
        setGateBusy(true);
        setGateStatus(`Reading ${name}...`);
        setBaked(null);
        try {
            const prev = await loadRawGatePreview(bytes);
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

    const armBuiltinVehicle = useCallback(
        (preset: (typeof BUILTIN_VEHICLES)[number]) => {
            const bundle = preset.build();
            onArmAsset({
                id: preset.id,
                name: preset.label,
                bundle,
                kind: "vehicle",
            });
            onModeChange("spawn");
            onClose();
        },
        [onArmAsset, onModeChange, onClose],
    );

    const armCloudEntry = useCallback(
        async (entry: CloudLibraryEntry, kind: "vehicle" | "prop") => {
            setVaultBusy(true);
            setVaultStatus(`Loading ${entry.key}...`);
            try {
                const res = await fetch(entry.resolvedUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const bytes = await res.arrayBuffer();
                const bundle =
                    kind === "vehicle"
                        ? (await rigPlayableVehicleGlb(bytes)).bundle
                        : await loadKhrGlb(bytes).catch(async () => (await bakeGateAssetGlb(bytes, { kind: "prop" })).bundle);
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
                const bundle = await loadKhrGlb(bytes).catch(
                    async () => (await bakeGateAssetGlb(bytes, { kind: "character" })).bundle,
                );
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

    if (!open || typeof document === "undefined") return null;

    const vehicles = world.query(vehicleSimQuery);
    const props = world.query(assemblySimQuery);

    return (
        <div
            style={S_BACKDROP}
            onKeyDown={(e) => {
                if (e.code === "Escape") {
                    e.stopPropagation();
                    onClose();
                }
            }}
        >
            <div style={S_TOPBAR}>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ color: "#38bdf8", fontWeight: 700, letterSpacing: "0.08em" }}>
                        SPAWN MENU
                    </span>
                    <button
                        type="button"
                        style={tab === "catalog" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("catalog")}
                    >
                        CATALOG
                    </button>
                    <button
                        type="button"
                        style={tab === "import" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("import")}
                    >
                        IMPORT MODEL
                    </button>
                    <button
                        type="button"
                        style={tab === "tools" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("tools")}
                    >
                        TOOLS &amp; WORLD ({vehicles.length + props.length})
                    </button>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ color: "#94a3b8" }}>
                        TOOL: <strong style={{ color: "#f59e0b" }}>{mode.toUpperCase()}</strong>
                        {armedAsset ? ` · ${armedAsset.name}` : ""}
                    </span>
                    <button type="button" style={S_BTN} onClick={onClose}>
                        [TAB / ESC] CLOSE
                    </button>
                </div>
            </div>

            <div style={{ flex: 1, overflow: "auto", padding: 16 }}>
                {tab === "catalog" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 1120 }}>
                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 8, letterSpacing: "0.06em" }}>
                                GARAGE VEHICLES (INSTANT SPAWN)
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
                            <div
                                style={{
                                    display: "flex",
                                    flexWrap: "wrap",
                                    gap: 8,
                                    alignItems: "center",
                                    marginBottom: 8,
                                }}
                            >
                                <span style={{ color: "#94a3b8", letterSpacing: "0.06em" }}>CLOUD LIBRARY</span>
                                <button
                                    type="button"
                                    style={vaultPrefix === "" ? S_BTN_ACTIVE : S_BTN}
                                    onClick={() => {
                                        setVaultPrefix("");
                                        void refreshCatalog("");
                                    }}
                                >
                                    ALL
                                </button>
                                {vaultFolders.map((folder) => (
                                    <button
                                        key={folder}
                                        type="button"
                                        style={vaultPrefix === folder ? S_BTN_ACTIVE : S_BTN}
                                        onClick={() => {
                                            setVaultPrefix(folder);
                                            void refreshCatalog(folder);
                                        }}
                                    >
                                        {folder.replace(/\/$/, "").toUpperCase()}
                                    </button>
                                ))}
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => void refreshCatalog()}
                                    disabled={vaultBusy}
                                >
                                    {vaultBusy ? "LOADING..." : "REFRESH"}
                                </button>
                                <input
                                    type="text"
                                    placeholder="Search models..."
                                    value={vaultSearch}
                                    onChange={(e) => setVaultSearch(e.target.value)}
                                    style={{ ...S_INPUT, flex: 1, minWidth: 180 }}
                                />
                                <span style={{ color: "#38bdf8" }}>{vaultStatus}</span>
                            </div>

                            <div
                                style={{
                                    border: "1px solid oklch(0.26 0.02 250)",
                                    borderRadius: 3,
                                    maxHeight: "48vh",
                                    overflow: "auto",
                                }}
                            >
                                {filteredVaultItems.map((entry) => (
                                    <div
                                        key={entry.key}
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "space-between",
                                            padding: "7px 12px",
                                            borderBottom: "1px solid oklch(0.20 0.015 250)",
                                        }}
                                    >
                                        <div>
                                            <strong style={{ color: "#f1f5f9" }}>{entry.key}</strong>
                                            {entry.size ? (
                                                <span style={{ color: "#64748b", marginLeft: 10 }}>
                                                    {(entry.size / 1024).toFixed(1)} KB
                                                </span>
                                            ) : null}
                                        </div>
                                        <div style={{ display: "flex", gap: 6 }}>
                                            <button
                                                type="button"
                                                style={S_BTN_ACTIVE}
                                                onClick={() => void armCloudEntry(entry, "vehicle")}
                                            >
                                                SPAWN VEHICLE
                                            </button>
                                            <button
                                                type="button"
                                                style={S_BTN}
                                                onClick={() => void armCloudEntry(entry, "prop")}
                                            >
                                                SPAWN PROP
                                            </button>
                                            <button
                                                type="button"
                                                style={S_BTN}
                                                onClick={() => void mountCloudCharacter(entry)}
                                            >
                                                USE CHARACTER
                                            </button>
                                            <button
                                                type="button"
                                                style={S_BTN}
                                                onClick={() => void editCloudInImporter(entry)}
                                            >
                                                CUSTOMIZE
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                ) : null}

                {tab === "import" ? (
                    <div style={{ display: "grid", gridTemplateColumns: "320px 1fr", gap: 20, maxWidth: 1120 }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            <GatePreviewCanvas
                                preview={preview}
                                rotDeg={rotDeg}
                                sizeAxis={sizeAxis}
                                targetMetres={targetMetres}
                            />
                            <div style={{ color: "#94a3b8", fontSize: 11 }}>
                                Blue arrow points forward · 1 m floor grid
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
                                SELECT .GLB MODEL FILE
                                <input
                                    type="file"
                                    accept=".glb,model/gltf-binary"
                                    onChange={onFileChange}
                                    style={{ display: "none" }}
                                />
                            </label>
                        </div>

                        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>MODEL NAME</span>
                                    <input
                                        type="text"
                                        placeholder="my_model"
                                        value={rawName}
                                        onChange={(e) => setRawName(e.target.value)}
                                        style={S_INPUT}
                                    />
                                </label>
                                <div>
                                    <div style={{ color: "#94a3b8", marginBottom: 4 }}>CATEGORY</div>
                                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                        {GATE_KINDS.map((k) => (
                                            <button
                                                key={k}
                                                type="button"
                                                style={gateKind === k ? S_BTN_ACTIVE : S_BTN}
                                                onClick={() => selectGateKind(k)}
                                            >
                                                {k.toUpperCase()}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                                <span style={{ color: "#94a3b8", marginRight: 4 }}>ORIENTATION:</span>
                                <button type="button" style={S_BTN} onClick={() => setRotDeg([0, 0, 0])}>
                                    RESET
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([rotDeg[0], (rotDeg[1] + 90) % 360, rotDeg[2]])}
                                >
                                    TURN 90°
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([rotDeg[0], (rotDeg[1] + 180) % 360, rotDeg[2]])}
                                >
                                    TURN 180°
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([(rotDeg[0] - 90) % 360, rotDeg[1], rotDeg[2]])}
                                >
                                    TILT UP (-90°)
                                </button>
                                <button
                                    type="button"
                                    style={S_BTN}
                                    onClick={() => setRotDeg([(rotDeg[0] + 90) % 360, rotDeg[1], rotDeg[2]])}
                                >
                                    TILT DOWN (+90°)
                                </button>
                            </div>

                            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>FIT BY</span>
                                    <select
                                        value={sizeAxis}
                                        onChange={(e) => setSizeAxis(e.target.value as GateSizeAxis)}
                                        style={S_INPUT}
                                    >
                                        <option value="span">OVERALL SIZE</option>
                                        <option value="x">WIDTH</option>
                                        <option value="y">HEIGHT</option>
                                        <option value="z">LENGTH</option>
                                    </select>
                                </label>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>SIZE (M)</span>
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
                                            <span style={{ color: "#94a3b8" }}>WEIGHT (KG)</span>
                                            <input
                                                type="number"
                                                step={50}
                                                value={massKg}
                                                onChange={(e) => setMassKg(Math.max(200, Number(e.target.value) || 1320))}
                                                style={S_INPUT}
                                            />
                                        </label>
                                        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                            <span style={{ color: "#94a3b8" }}>POWER (HP)</span>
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
                                        borderRadius: 3,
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
                                            SPAWN WITH TOOLGUN
                                        </button>
                                        {baked.kind === "character" ? (
                                            <button
                                                type="button"
                                                style={S_BTN_ACTIVE}
                                                onClick={() => {
                                                    onMountActorBundle(baked.bundle);
                                                    onClose();
                                                }}
                                            >
                                                USE AS CHARACTER
                                            </button>
                                        ) : null}
                                        {baked.kind === "handheld" ? (
                                            <button
                                                type="button"
                                                style={S_BTN_ACTIVE}
                                                onClick={() => {
                                                    onEquipHeldBundle(baked.bundle);
                                                    onClose();
                                                }}
                                            >
                                                EQUIP IN HAND
                                            </button>
                                        ) : null}
                                        <button
                                            type="button"
                                            style={S_BTN}
                                            onClick={() => void onSaveToLibrary()}
                                            disabled={gateBusy}
                                        >
                                            SAVE TO LIBRARY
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
                                                    SPAWN PART #{idx + 1}: {it.name}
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
                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 6 }}>TOOLGUN ACTION (CLICK OR [T])</div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                {TOOLGUN_MODES.map((m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        style={mode === m ? S_BTN_ACTIVE : S_BTN}
                                        onClick={() => onModeChange(m)}
                                    >
                                        {m === "c12" ? "BUILD" : m.toUpperCase()}
                                    </button>
                                ))}
                                <button type="button" style={S_BTN} onClick={onClearWorldSpawns}>
                                    CLEAR SPAWNED ITEMS
                                </button>
                                <button type="button" style={S_BTN} onClick={() => onMountActorBundle(null)}>
                                    RESET CHARACTER
                                </button>
                            </div>
                        </div>

                        {mode === "c12" ? (
                            <div>
                                <div style={{ color: "#94a3b8", marginBottom: 6 }}>
                                    BUILDING PIECE ([R] ROTATES 30° · CURRENT: {yawStep * 30}°)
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
                                        ROTATE +30° ([R])
                                    </button>
                                </div>
                            </div>
                        ) : null}

                        {mode === "suika" ? (
                            <div>
                                <div style={{ color: "#94a3b8", marginBottom: 6 }}>SUIKA SHAPE TIER</div>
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
                            <div style={{ color: "#94a3b8", marginBottom: 6 }}>
                                ACTIVE SCENE OBJECTS ({vehicles.length} VEHICLES · {props.length} PROPS)
                            </div>
                            <div
                                style={{
                                    border: "1px solid oklch(0.26 0.02 250)",
                                    borderRadius: 3,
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
                                                justifyContent: "space-between",
                                                alignItems: "center",
                                                padding: "6px 10px",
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
                                                    DRIVE
                                                </button>
                                                <button
                                                    type="button"
                                                    style={S_BTN}
                                                    onClick={() => kolmoActions(world).toggleVehicleHeadlights(ve)}
                                                >
                                                    HEADLIGHTS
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
                                                padding: "6px 10px",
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
            </div>
        </div>
    );
}
