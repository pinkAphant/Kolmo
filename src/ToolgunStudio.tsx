import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { createAssetVault, type VaultAssetEntry } from "@khr3/assets";
import { loadKhrGlb, type KhrAssetBundle } from "@khr3/core";
import type { World } from "koota";
import { rigPlayableVehicleGlb } from "./autoRigCar.js";
import {
    ActorTrait,
    AssemblyTrait,
    TransformTrait,
    VehicleTrait,
    VelocityTrait,
    assemblySimQuery,
    kolmoActions,
    vehicleSimQuery,
} from "./ecs/index.js";
import {
    DEFAULT_GATE_TARGETS,
    bakeGateAssetGlb,
    loadRawGatePreview,
    type GateAssetKind,
    type GateBakeResult,
    type GateSizeAxis,
    type RawGatePreview,
} from "./gate.js";
import { DEFAULT_SUIKA_TIERS } from "./suika.js";
import type { KolmoArmedAsset, ToolgunMode } from "./Toolgun.js";
import type { KolmoC12PieceKind } from "./world.js";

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

const GATE_KINDS: readonly GateAssetKind[] = ["character", "vehicle", "handheld", "building", "prop", "junk"];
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
    background: "oklch(0.11 0.012 255 / 0.84)",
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

        // +Z forward indicator arrow on ground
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
    const [tab, setTab] = useState<"gate" | "vault" | "modes">("gate");

    // Tab 1: SI Asset Gate state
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
    const [uploadKey, setUploadKey] = useState<string>("");
    const [uploadToken, setUploadToken] = useState<string>("");

    // Tab 2: Live R2 Vault state (opt-in: only auto-queries when user configured VITE_KOLMO_VAULT_URL or saved localStorage url)
    const [vaultUrl, setVaultUrl] = useState<string>(() => {
        if (typeof localStorage !== "undefined") {
            const saved = localStorage.getItem("kolmo.vaultUrl");
            if (saved && saved.trim()) return saved.trim();
        }
        const envUrl =
            (typeof import.meta !== "undefined" &&
                (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_KOLMO_VAULT_URL) ||
            "";
        return envUrl.trim();
    });
    const [vaultPrefix, setVaultPrefix] = useState<string>("");
    const [vaultSearch, setVaultSearch] = useState<string>("");
    const [vaultFolders, setVaultFolders] = useState<readonly string[]>([]);
    const [vaultItems, setVaultItems] = useState<readonly VaultAssetEntry[]>([]);
    const [vaultBusy, setVaultBusy] = useState<boolean>(false);
    const [vaultStatus, setVaultStatus] = useState<string>("");

    const selectGateKind = useCallback((k: GateAssetKind) => {
        setGateKind(k);
        const def = DEFAULT_GATE_TARGETS[k];
        setSizeAxis(def.sizeAxis);
        setTargetMetres(def.targetMetres);
        setBaked(null);
    }, []);

    const ingestRawFile = useCallback(async (name: string, bytes: ArrayBuffer) => {
        setGateBusy(true);
        setGateStatus(`Inspecting ${name}...`);
        setBaked(null);
        try {
            const prev = await loadRawGatePreview(bytes);
            setRawName(name.replace(/\.glb$/i, ""));
            setRawBytes(bytes);
            setPreview(prev);
            const guessedKind: GateAssetKind = prev.boneCount >= 12 ? "character" : "vehicle";
            const def = DEFAULT_GATE_TARGETS[guessedKind];
            setGateKind(guessedKind);
            setSizeAxis(def.sizeAxis);
            setTargetMetres(def.targetMetres);
            setUploadKey(`${guessedKind}s/${name.replace(/[^a-zA-Z0-9_.-]/g, "_")}`);
            setGateStatus(
                `Loaded ${name}: raw [${prev.rawSizeM[0]} × ${prev.rawSizeM[1]} × ${prev.rawSizeM[2]} m], ${prev.meshCount} meshes, ${prev.triangleCount} tris, ${prev.boneCount} bones`,
            );
        } catch (err) {
            setGateStatus(`Preview failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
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

    const onRunBake = useCallback(async () => {
        if (!rawBytes) return;
        setGateBusy(true);
        setGateStatus("Baking [1, 1, 1] SI .glb...");
        try {
            const res = await bakeGateAssetGlb(rawBytes, {
                kind: gateKind,
                rotDeg,
                sizeAxis,
                targetMetres,
                massKg: gateKind === "vehicle" ? massKg : undefined,
                engineHorsepower: gateKind === "vehicle" ? engineHp : undefined,
            });
            setBaked(res);
            const r2 = (n: number): string => n.toFixed(2);
            setGateStatus(
                `VALID [1, 1, 1] SI ${res.kind.toUpperCase()} (${r2(res.sizeM[0])} × ${r2(res.sizeM[1])} × ${r2(res.sizeM[2])} m, ${(res.glb.byteLength / 1024).toFixed(1)} KB${res.splitItems ? `, ${res.splitItems.length} islands` : ""})`,
            );
        } catch (err) {
            setGateStatus(`Gate bake failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setGateBusy(false);
        }
    }, [rawBytes, gateKind, rotDeg, sizeAxis, targetMetres, massKg, engineHp]);

    const onDownloadBaked = useCallback(() => {
        if (!baked) return;
        const blob = new Blob([baked.glb], { type: "model/gltf-binary" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${rawName || baked.kind}.khr.glb`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, [baked, rawName]);

    const onUploadBaked = useCallback(async () => {
        if (!baked || !uploadKey.trim()) return;
        setGateBusy(true);
        setGateStatus(`Uploading ${uploadKey.trim()} to ${vaultUrl}...`);
        try {
            const vault = createAssetVault(vaultUrl);
            const res = await vault.upload(uploadKey.trim(), baked.glb, uploadToken.trim() || undefined);
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            setGateStatus(`Uploaded ${uploadKey.trim()} -> ${vault.url(uploadKey.trim())}`);
        } catch (err) {
            setGateStatus(`Upload failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setGateBusy(false);
        }
    }, [baked, uploadKey, uploadToken, vaultUrl]);

    const refreshVault = useCallback(
        async (prefixOverride?: string) => {
            const pfx = prefixOverride !== undefined ? prefixOverride : vaultPrefix;
            setVaultBusy(true);
            setVaultStatus(`Querying ${vaultUrl}...`);
            try {
                if (typeof localStorage !== "undefined") {
                    localStorage.setItem("kolmo.vaultUrl", vaultUrl);
                }
                const client = createAssetVault(vaultUrl);
                try {
                    const tree = await client.listPrefix(pfx);
                    const glbs = tree.items.filter((it) => /\.glb$/i.test(it.key));
                    setVaultFolders(tree.folders);
                    setVaultItems(glbs);
                    setVaultStatus(`${glbs.length} .glb assets, ${tree.folders.length} folders in /${tree.prefix}`);
                    return;
                } catch {
                    // Fallback to manifest.json when worker only exposes static manifest
                }
                const all = await client.list();
                const filtered = all.filter(
                    (it) => /\.glb$/i.test(it.key) && (!pfx || it.key.startsWith(pfx)),
                );
                setVaultFolders([]);
                setVaultItems(filtered);
                setVaultStatus(`${filtered.length} .glb assets from manifest`);
            } catch (err) {
                setVaultItems([]);
                setVaultFolders([]);
                setVaultStatus(`Vault error: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
                setVaultBusy(false);
            }
        },
        [vaultUrl, vaultPrefix],
    );

    useEffect(() => {
        if (open && tab === "vault" && vaultUrl.trim() && vaultItems.length === 0 && !vaultBusy) {
            void refreshVault();
        }
    }, [open, tab, vaultUrl, vaultItems.length, vaultBusy, refreshVault]);

    const filteredVaultItems = useMemo(() => {
        const q = vaultSearch.trim().toLowerCase();
        if (!q) return vaultItems;
        return vaultItems.filter((it) => it.key.toLowerCase().includes(q));
    }, [vaultItems, vaultSearch]);

    const armVaultEntry = useCallback(
        async (entry: VaultAssetEntry, kind: "vehicle" | "prop") => {
            setVaultBusy(true);
            setVaultStatus(`Loading ${entry.key}...`);
            try {
                const client = createAssetVault(vaultUrl);
                const bytes = await client.fetchBytes(entry.key);
                const bundle =
                    kind === "vehicle"
                        ? (await rigPlayableVehicleGlb(bytes)).bundle
                        : await loadKhrGlb(bytes).catch(async () => (await bakeGateAssetGlb(bytes, { kind: "prop" })).bundle);
                const label = entry.key.split("/").pop()?.replace(/\.glb$/i, "") || entry.key;
                onArmAsset({
                    id: entry.key,
                    name: label,
                    src: client.url(entry.key),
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
        [vaultUrl, onArmAsset, onModeChange, onClose],
    );

    const mountVaultActor = useCallback(
        async (entry: VaultAssetEntry) => {
            setVaultBusy(true);
            setVaultStatus(`Mounting ${entry.key} on <Actor>...`);
            try {
                const client = createAssetVault(vaultUrl);
                const bytes = await client.fetchBytes(entry.key);
                const bundle = await loadKhrGlb(bytes).catch(
                    async () => (await bakeGateAssetGlb(bytes, { kind: "character" })).bundle,
                );
                onMountActorBundle(bundle);
                setVaultStatus(`Mounted ${entry.key} on <Actor>`);
                onClose();
            } catch (err) {
                setVaultStatus(`Actor mount failed: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
                setVaultBusy(false);
            }
        },
        [vaultUrl, onMountActorBundle, onClose],
    );

    const openVaultInGate = useCallback(
        async (entry: VaultAssetEntry) => {
            setVaultBusy(true);
            try {
                const client = createAssetVault(vaultUrl);
                const bytes = await client.fetchBytes(entry.key);
                setTab("gate");
                await ingestRawFile(entry.key.split("/").pop() || entry.key, bytes);
            } catch (err) {
                setVaultStatus(`Fetch failed: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
                setVaultBusy(false);
            }
        },
        [vaultUrl, ingestRawFile],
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
                        KOLMO TOOLGUN STUDIO [1,1,1 SI]
                    </span>
                    <button
                        type="button"
                        style={tab === "gate" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("gate")}
                    >
                        1. SI ASSET GATE
                    </button>
                    <button
                        type="button"
                        style={tab === "vault" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("vault")}
                    >
                        2. LIVE R2 VAULT
                    </button>
                    <button
                        type="button"
                        style={tab === "modes" ? S_BTN_ACTIVE : S_BTN}
                        onClick={() => setTab("modes")}
                    >
                        3. MODES &amp; ECS ({vehicles.length + props.length})
                    </button>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ color: "#94a3b8" }}>
                        MODE: <strong style={{ color: "#f59e0b" }}>{mode.toUpperCase()}</strong>
                        {armedAsset ? ` · ARMED: ${armedAsset.name}` : ""}
                    </span>
                    <button type="button" style={S_BTN} onClick={onClose}>
                        [TAB / ESC] RESUME
                    </button>
                </div>
            </div>

            <div style={{ flex: 1, overflow: "auto", padding: 16 }}>
                {tab === "gate" ? (
                    <div style={{ display: "grid", gridTemplateColumns: "320px 1fr", gap: 20, maxWidth: 1120 }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            <GatePreviewCanvas
                                preview={preview}
                                rotDeg={rotDeg}
                                sizeAxis={sizeAxis}
                                targetMetres={targetMetres}
                            />
                            <div style={{ color: "#94a3b8", fontSize: 11 }}>
                                Cyan arrow = <strong>+Z Forward</strong> · Grid = <strong>1.0 m SI</strong>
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
                                DROP OR SELECT RAW .GLB FILE
                                <input
                                    type="file"
                                    accept=".glb,model/gltf-binary"
                                    onChange={onFileChange}
                                    style={{ display: "none" }}
                                />
                            </label>
                        </div>

                        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                            <div>
                                <div style={{ color: "#94a3b8", marginBottom: 6 }}>ASSET CLASS</div>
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

                            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>ROT X (deg)</span>
                                    <input
                                        type="number"
                                        step={90}
                                        value={rotDeg[0]}
                                        onChange={(e) => setRotDeg([Number(e.target.value) || 0, rotDeg[1], rotDeg[2]])}
                                        style={S_INPUT}
                                    />
                                </label>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>ROT Y (deg, +Z fwd)</span>
                                    <input
                                        type="number"
                                        step={90}
                                        value={rotDeg[1]}
                                        onChange={(e) => setRotDeg([rotDeg[0], Number(e.target.value) || 0, rotDeg[2]])}
                                        style={S_INPUT}
                                    />
                                </label>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>ROT Z (deg)</span>
                                    <input
                                        type="number"
                                        step={90}
                                        value={rotDeg[2]}
                                        onChange={(e) => setRotDeg([rotDeg[0], rotDeg[1], Number(e.target.value) || 0])}
                                        style={S_INPUT}
                                    />
                                </label>
                            </div>

                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                <button type="button" style={S_BTN} onClick={() => setRotDeg([0, 0, 0])}>
                                    0° RESET
                                </button>
                                <button type="button" style={S_BTN} onClick={() => setRotDeg([rotDeg[0], (rotDeg[1] + 90) % 360, rotDeg[2]])}>
                                    Y +90°
                                </button>
                                <button type="button" style={S_BTN} onClick={() => setRotDeg([rotDeg[0], (rotDeg[1] + 180) % 360, rotDeg[2]])}>
                                    Y 180°
                                </button>
                                <button type="button" style={S_BTN} onClick={() => setRotDeg([(rotDeg[0] - 90) % 360, rotDeg[1], rotDeg[2]])}>
                                    X -90° (Z-UP -&gt; Y-UP)
                                </button>
                                <button type="button" style={S_BTN} onClick={() => setRotDeg([(rotDeg[0] + 90) % 360, rotDeg[1], rotDeg[2]])}>
                                    X +90°
                                </button>
                            </div>

                            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>REFERENCE AXIS</span>
                                    <select
                                        value={sizeAxis}
                                        onChange={(e) => setSizeAxis(e.target.value as GateSizeAxis)}
                                        style={S_INPUT}
                                    >
                                        <option value="span">MAX SPAN</option>
                                        <option value="x">WIDTH (X)</option>
                                        <option value="y">HEIGHT (Y)</option>
                                        <option value="z">LENGTH (Z)</option>
                                    </select>
                                </label>
                                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <span style={{ color: "#94a3b8" }}>TARGET METRES</span>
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
                                            <span style={{ color: "#94a3b8" }}>MASS (KG)</span>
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

                            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                <button
                                    type="button"
                                    disabled={!rawBytes || gateBusy}
                                    style={rawBytes ? S_BTN_ACTIVE : S_BTN}
                                    onClick={onRunBake}
                                >
                                    {gateBusy ? "BAKING..." : "BAKE [1, 1, 1] SI KHR .GLB"}
                                </button>
                                <span style={{ color: "#38bdf8" }}>{gateStatus}</span>
                            </div>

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
                                        {baked.kind === "character" ? (
                                            <button
                                                type="button"
                                                style={S_BTN_ACTIVE}
                                                onClick={() => {
                                                    onMountActorBundle(baked.bundle);
                                                    onClose();
                                                }}
                                            >
                                                MOUNT ON PLAYER &lt;ACTOR&gt;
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
                                                EQUIP AS HELD TOOLGUN
                                            </button>
                                        ) : null}
                                        <button
                                            type="button"
                                            style={S_BTN_ACTIVE}
                                            onClick={() => {
                                                onArmAsset({
                                                    id: `gated-${rawName || baked.kind}-${Date.now()}`,
                                                    name: rawName || baked.kind,
                                                    bundle: baked.bundle,
                                                    kind: baked.kind === "vehicle" ? "vehicle" : "prop",
                                                    fixed: baked.kind === "building",
                                                });
                                                onModeChange("spawn");
                                                onClose();
                                            }}
                                        >
                                            ARM ON TOOLGUN (SPAWN IN WORLD)
                                        </button>
                                        <button type="button" style={S_BTN} onClick={onDownloadBaked}>
                                            DOWNLOAD .KHR.GLB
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
                                                            id: `junk-${it.name}-${Date.now()}`,
                                                            name: it.name,
                                                            bundle: it.bundle,
                                                            kind: "prop",
                                                        });
                                                        onModeChange("spawn");
                                                        onClose();
                                                    }}
                                                >
                                                    ARM ISLAND #{idx + 1}: {it.name} ({it.sizeM[0].toFixed(2)}m)
                                                </button>
                                            ))}
                                        </div>
                                    ) : null}

                                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                        <input
                                            type="text"
                                            placeholder="R2 key (e.g. cars/my_coupe.glb)"
                                            value={uploadKey}
                                            onChange={(e) => setUploadKey(e.target.value)}
                                            style={{ ...S_INPUT, flex: 1 }}
                                        />
                                        <input
                                            type="password"
                                            placeholder="Vault token (optional)"
                                            value={uploadToken}
                                            onChange={(e) => setUploadToken(e.target.value)}
                                            style={{ ...S_INPUT, width: 180 }}
                                        />
                                        <button type="button" style={S_BTN} onClick={onUploadBaked} disabled={gateBusy}>
                                            UPLOAD TO R2 VAULT
                                        </button>
                                    </div>
                                </div>
                            ) : null}
                        </div>
                    </div>
                ) : null}

                {tab === "vault" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 1120 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                            <span style={{ color: "#94a3b8" }}>R2 WORKER URL:</span>
                            <input
                                type="text"
                                value={vaultUrl}
                                onChange={(e) => setVaultUrl(e.target.value)}
                                style={{ ...S_INPUT, width: 320 }}
                            />
                            <input
                                type="text"
                                placeholder="Prefix (e.g. cars/)"
                                value={vaultPrefix}
                                onChange={(e) => setVaultPrefix(e.target.value)}
                                style={{ ...S_INPUT, width: 170 }}
                            />
                            <button type="button" style={S_BTN_ACTIVE} onClick={() => void refreshVault()} disabled={vaultBusy}>
                                {vaultBusy ? "LOADING..." : "QUERY VAULT"}
                            </button>
                            <input
                                type="text"
                                placeholder="Filter keys..."
                                value={vaultSearch}
                                onChange={(e) => setVaultSearch(e.target.value)}
                                style={{ ...S_INPUT, flex: 1 }}
                            />
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                            <button
                                type="button"
                                style={vaultPrefix === "" ? S_BTN_ACTIVE : S_BTN}
                                onClick={() => {
                                    setVaultPrefix("");
                                    void refreshVault("");
                                }}
                            >
                                / (ROOT)
                            </button>
                            {vaultFolders.map((folder) => (
                                <button
                                    key={folder}
                                    type="button"
                                    style={vaultPrefix === folder ? S_BTN_ACTIVE : S_BTN}
                                    onClick={() => {
                                        setVaultPrefix(folder);
                                        void refreshVault(folder);
                                    }}
                                >
                                    /{folder}
                                </button>
                            ))}
                            <span style={{ color: "#38bdf8", marginLeft: 8 }}>{vaultStatus}</span>
                        </div>

                        <div
                            style={{
                                border: "1px solid oklch(0.26 0.02 250)",
                                borderRadius: 3,
                                maxHeight: "62vh",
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
                                            onClick={() => void armVaultEntry(entry, "vehicle")}
                                        >
                                            ARM VEHICLE
                                        </button>
                                        <button
                                            type="button"
                                            style={S_BTN}
                                            onClick={() => void armVaultEntry(entry, "prop")}
                                        >
                                            ARM PROP
                                        </button>
                                        <button
                                            type="button"
                                            style={S_BTN}
                                            onClick={() => void mountVaultActor(entry)}
                                        >
                                            MOUNT ACTOR
                                        </button>
                                        <button
                                            type="button"
                                            style={S_BTN}
                                            onClick={() => void openVaultInGate(entry)}
                                        >
                                            SI GATE
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                ) : null}

                {tab === "modes" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 1120 }}>
                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 6 }}>ACTIVE TOOLGUN FIRE MODE (RMB / [T])</div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                {TOOLGUN_MODES.map((m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        style={mode === m ? S_BTN_ACTIVE : S_BTN}
                                        onClick={() => onModeChange(m)}
                                    >
                                        {m.toUpperCase()}
                                    </button>
                                ))}
                                <button type="button" style={S_BTN} onClick={onClearWorldSpawns}>
                                    CLEAR TOOLGUN SPAWNS / DECALS / SHARDS
                                </button>
                                <button type="button" style={S_BTN} onClick={() => onMountActorBundle(null)}>
                                    RESET &lt;ACTOR&gt; OVERRIDE
                                </button>
                            </div>
                        </div>

                        {mode === "c12" ? (
                            <div>
                                <div style={{ color: "#94a3b8", marginBottom: 6 }}>
                                    @KHR3/C12 ARCHITECTURAL PIECE (3.00 m MODULE · [R] ROTATES 30°: {yawStep * 30}°)
                                </div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                    {C12_KINDS.map((p) => (
                                        <button
                                            key={p}
                                            type="button"
                                            style={c12Piece === p ? S_BTN_ACTIVE : S_BTN}
                                            onClick={() => onC12PieceChange(p)}
                                        >
                                            {p}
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
                                <div style={{ color: "#94a3b8", marginBottom: 6 }}>SUIKA MERGE TIER</div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                    {DEFAULT_SUIKA_TIERS.map((t) => (
                                        <button
                                            key={t.tier}
                                            type="button"
                                            style={suikaTier === t.tier ? S_BTN_ACTIVE : S_BTN}
                                            onClick={() => onSuikaTierChange(t.tier)}
                                        >
                                            T{t.tier} {t.label} ({t.radiusM}m)
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ) : null}

                        <div>
                            <div style={{ color: "#94a3b8", marginBottom: 6 }}>
                                LIVE KOOTA WORLD ENTITIES ({vehicles.length} VEHICLES · {props.length} ASSEMBLIES)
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
                                                <strong style={{ color: "#38bdf8" }}>[VEHICLE] {vt.label}</strong>{" "}
                                                pos=[{tf.x.toFixed(1)}, {tf.y.toFixed(1)}, {tf.z.toFixed(1)}]m ·{" "}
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
                                                    BOARD
                                                </button>
                                                <button
                                                    type="button"
                                                    style={S_BTN}
                                                    onClick={() => kolmoActions(world).toggleVehicleHeadlights(ve)}
                                                >
                                                    LIGHTS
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
                                                <strong style={{ color: "#cbd5e1" }}>
                                                    [{at.fixed ? "STATIC" : "DYNAMIC"}] {at.id}
                                                </strong>{" "}
                                                pos=[{tf.x.toFixed(1)}, {tf.y.toFixed(1)}, {tf.z.toFixed(1)}]m · root=
                                                {at.rootBodyName || "scene"}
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
