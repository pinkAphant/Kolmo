import { useStrictModeDispose } from "../../src/playContext.ts";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Download, Play, RotateCw, Scissors, Shirt, Trash2, Upload, X } from "lucide-react";
import { cloneKolmoBundle, type KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { disposeObjectTree } from "../../src/cad/presentation.ts";
import { bakeGateAssetGlb, loadRawGatePreview } from "../../src/gate.ts";
import { discoverHumanoidBones, generateHumanoidLocomotionClips } from "../../src/humanoidClips.ts";
import {
    ARKIT_EXPRESSION_PRESETS,
    applyArkitBlendshapes,
    applyBodyArchetypeMorph,
    chopVrmParts,
    discoverArkitMorphMeshes,
    exportPersonBundleToKhrGlb,
    fitWardrobeToPersonBundle,
    graftHandsToVrm,
    graftHeadToVrm,
    stepProceduralArkitIdle,
    type ArkitBlendshapeWeights,
    type ArkitExpressionPresetId,
    type GarmentPresetId,
    type GarmentSlot,
    type WardrobeLayerSpec,
} from "../../src/people/index.ts";

const GARMENT_SLOTS: readonly GarmentSlot[] = [
    "top",
    "vest",
    "jacket",
    "bottom",
    "dress",
    "skirt",
    "shoes",
    "belt",
];

const GARMENT_PRESETS: readonly { readonly id: GarmentPresetId; readonly label: string; readonly slot: GarmentSlot }[] = [
    { id: "tank", label: "Tank", slot: "top" },
    { id: "vest", label: "Vest", slot: "vest" },
    { id: "crop-jacket", label: "Jacket", slot: "jacket" },
    { id: "cargo-pants", label: "Pants", slot: "bottom" },
    { id: "denim-shorts", label: "Shorts", slot: "bottom" },
];

interface WardrobeItemState {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly slot: GarmentSlot;
    readonly preset?: GarmentPresetId;
    readonly colorHex?: string;
    readonly scene?: THREE.Group;
    readonly snugMm: number;
    readonly sizeMul: number;
    readonly widthMul: number;
    readonly offsetY: number;
    readonly offsetZ: number;
    readonly turnSteps: number;
}

function guessSlotFromFilename(filename: string): GarmentSlot {
    const n = filename.toLowerCase();
    if (/shoe|boot|sneaker|heel|sandal|foot/.test(n)) return "shoes";
    if (/belt|waist|strap/.test(n)) return "belt";
    if (/jacket|coat|hoodie|blazer|cardigan|parka|outer/.test(n)) return "jacket";
    if (/vest|harness|armor|chestplate/.test(n)) return "vest";
    if (/dress|gown|jumpsuit|romper/.test(n)) return "dress";
    if (/skirt|kilt/.test(n)) return "skirt";
    if (/pant|jean|short|trouser|legging|bottom|cargo|jogger/.test(n)) return "bottom";
    return "top";
}

const BUILTIN_ARKIT_HEADS: readonly {
    readonly id: string;
    readonly label: string;
    readonly url: string;
}[] = [
    { id: "tris", label: "Tris", url: "/heads/tris_head_arkit.glb" },
    { id: "tex", label: "Tex", url: "/heads/tex_head_arkit.glb" },
    { id: "angel", label: "Angel", url: "/heads/angel_head_arkit.glb" },
];

const ARKIT_PRESET_LABELS: readonly { readonly id: ArkitExpressionPresetId; readonly label: string }[] = [
    { id: "neutral", label: "Neutral" },
    { id: "smile", label: "Smile" },
    { id: "grin", label: "Grin" },
    { id: "wink", label: "Wink" },
    { id: "surprise", label: "Surprise" },
    { id: "angry", label: "Angry" },
    { id: "talk", label: "Talk" },
    { id: "cheeky", label: "Cheeky" },
];

export interface CharacterMakerProps {
    readonly baseVrmBundle: KolmoAssetBundle | null;
    readonly onApplyAndPlay: (characterBundle: KolmoAssetBundle) => void;
    readonly onClose: () => void;
}

type PreviewClipMode = "tpose" | "idle" | "walk";

function CharacterViewport({
    bundle,
    clipMode,
    focusHead,
    arkitWeights,
    arkitAutoIdle,
    arkitMeshes,
}: {
    readonly bundle: KolmoAssetBundle;
    readonly clipMode: PreviewClipMode;
    readonly focusHead: boolean;
    readonly arkitWeights: ArkitBlendshapeWeights;
    readonly arkitAutoIdle: boolean;
    readonly arkitMeshes: readonly THREE.Mesh[];
}): React.JSX.Element {
    const { camera, gl } = useThree();
    const orbitRef = useRef<OrbitControls | null>(null);
    const arkitClockRef = useRef(0);

    useEffect(() => {
        const orbit = new OrbitControls(camera, gl.domElement);
        orbit.enableDamping = true;
        orbit.dampingFactor = 0.08;
        orbit.minDistance = 0.25;
        orbit.maxDistance = 6.0;
        orbit.target.set(0, 0.92, 0);
        camera.position.set(0.55, 1.18, 2.65);
        orbit.update();
        orbitRef.current = orbit;
        return () => {
            orbitRef.current = null;
            orbit.dispose();
        };
    }, [camera, gl]);

    useEffect(() => {
        const orbit = orbitRef.current;
        if (!orbit) return;
        if (focusHead) {
            orbit.target.set(0, 1.52, 0);
            camera.position.set(0.22, 1.58, 0.72);
        } else {
            orbit.target.set(0, 0.92, 0);
            camera.position.set(0.55, 1.18, 2.65);
        }
        orbit.update();
    }, [camera, focusHead]);

    const mixerRig = useMemo(() => {
        const bones = discoverHumanoidBones(bundle.scene);
        if (!bones) return null;
        const clips =
            bundle.scene.animations && bundle.scene.animations.length > 0
                ? bundle.scene.animations
                : generateHumanoidLocomotionClips(bones);
        if (clips.length === 0) return null;
        const mixer = new THREE.AnimationMixer(bundle.scene);
        return { mixer, clips };
    }, [bundle]);

    useEffect(() => {
        if (!mixerRig) return;
        mixerRig.mixer.stopAllAction();
        if (clipMode === "tpose") {
            // stopAllAction restores the imported rest transforms, including bone rolls.
            bundle.scene.updateMatrixWorld(true);
            return;
        }
        const wanted = clipMode === "walk" ? "walk" : "idle";
        const found =
            mixerRig.clips.find((c) => c.name.toLowerCase().includes(wanted)) ?? mixerRig.clips[0];
        if (found) {
            mixerRig.mixer.clipAction(found).reset().play();
        }
        return () => {
            mixerRig.mixer.stopAllAction();
        };
    }, [bundle, clipMode, mixerRig]);

    useFrame((_, dt) => {
        const clampedDt = Math.min(dt, 0.05);
        orbitRef.current?.update();
        if (mixerRig && clipMode !== "tpose") {
            mixerRig.mixer.update(clampedDt);
        }
        if (arkitAutoIdle && arkitMeshes.length > 0) {
            arkitClockRef.current += clampedDt;
            stepProceduralArkitIdle(arkitMeshes, arkitClockRef.current, arkitWeights);
        }
    });

    return (
        <>
            <color attach="background" args={["#121a16"]} />
            <hemisphereLight args={["#f4faf2", "#2b3a30", 1.3]} />
            <directionalLight position={[3, 5, 4]} intensity={1.45} castShadow />
            <directionalLight position={[-3, 2.5, -3]} intensity={0.6} color="#b7d7c2" />
            <primitive object={bundle.scene} dispose={null} />
            <gridHelper args={[6, 12, "#3e5a38", "#223027"]} position={[0, 0.001, 0]} />
        </>
    );
}

export function CharacterMaker({
    baseVrmBundle,
    onApplyAndPlay,
    onClose,
}: CharacterMakerProps): React.JSX.Element {
    const [uploadedVrm, setUploadedVrm] = useState<KolmoAssetBundle | null>(null);
    const [uploadedVrmName, setUploadedVrmName] = useState<string>("");

    // Continuous 3-archetype slider directly deforming the VRM mesh: 0.0 = Lithe, 0.5 = Base VRM, 1.0 = Heavy
    const [morph01, setMorph01] = useState<number>(0.5);

    // Head surgery & custom head graft state
    const [chopHead, setChopHead] = useState<boolean>(false);
    const [neckCutOffsetM, setNeckCutOffsetM] = useState<number>(-0.008);
    const [customHeadScene, setCustomHeadScene] = useState<THREE.Group | null>(null);
    const [customHeadName, setCustomHeadName] = useState<string>("");
    const [headScale, setHeadScale] = useState<number>(1.0);
    const [headOffsetY, setHeadOffsetY] = useState<number>(0.0);
    const [headOffsetZ, setHeadOffsetZ] = useState<number>(0.0);
    const [headTurnSteps, setHeadTurnSteps] = useState<number>(0);

    // Hand surgery & custom hand graft state
    const [chopHands, setChopHands] = useState<boolean>(false);
    const [wristCutOffsetM, setWristCutOffsetM] = useState<number>(-0.004);
    const [customHandScene, setCustomHandScene] = useState<THREE.Group | null>(null);
    const [customHandName, setCustomHandName] = useState<string>("");
    const [handScale, setHandScale] = useState<number>(1.0);
    const [handSourceSide, setHandSourceSide] = useState<"left" | "right">("left");

    const [clipMode, setClipMode] = useState<PreviewClipMode>("idle");
    const [focusHead, setFocusHead] = useState<boolean>(false);
    const [statusMsg, setStatusMsg] = useState<string>("");
    const [arkitPreset, setArkitPreset] = useState<ArkitExpressionPresetId>("neutral");
    const [arkitWeights, setArkitWeights] = useState<ArkitBlendshapeWeights>({});
    const [arkitAutoIdle, setArkitAutoIdle] = useState<boolean>(true);
    const [arkitMeshes, setArkitMeshes] = useState<readonly THREE.Mesh[]>([]);
    const hasArkitHead = arkitMeshes.length > 0;
    const [loadingHeadId, setLoadingHeadId] = useState<string>("");

    // Multi-layer BVH wardrobe fitting state
    const [wardrobeItems, setWardrobeItems] = useState<readonly WardrobeItemState[]>([]);
    const [maskOccludedBody, setMaskOccludedBody] = useState<boolean>(true);
    const [expandedGarmentId, setExpandedGarmentId] = useState<string>("");
    const [surgeryTick, setSurgeryTick] = useState<number>(0);

    const vrmInputRef = useRef<HTMLInputElement>(null);
    const headInputRef = useRef<HTMLInputElement>(null);
    const handInputRef = useRef<HTMLInputElement>(null);
    const garmentInputRef = useRef<HTMLInputElement>(null);
    const wardrobeScenes = useMemo(() => new Set<THREE.Group>(), []);
    useEffect(() => {
        const next = new Set(wardrobeItems.map(item => item.scene));
        for (const scene of wardrobeScenes) {
            if (next.has(scene)) continue;
            disposeObjectTree(scene);
            wardrobeScenes.delete(scene);
        }
        for (const scene of next) if (scene) wardrobeScenes.add(scene);
    }, [wardrobeItems, wardrobeScenes]);
    useStrictModeDispose(wardrobeScenes, scenes => {
        for (const scene of scenes) disposeObjectTree(scene);
        scenes.clear();
    });
    useStrictModeDispose(uploadedVrm, disposeKhrBundle);
    useStrictModeDispose(customHeadScene, disposeObjectTree);
    useStrictModeDispose(customHandScene, disposeObjectTree);

    const activeVrmDonor = uploadedVrm ?? baseVrmBundle;

    // Clone real VRM bundle exclusively (zero procedural block-mannequin fallback)
    const workingBundle = useMemo<KolmoAssetBundle | null>(
        () => (activeVrmDonor ? cloneKolmoBundle(activeVrmDonor) : null),
        [activeVrmDonor],
    );

    useStrictModeDispose(workingBundle, disposeKhrBundle);
    useEffect(() => {
        if (!workingBundle) return;
        applyBodyArchetypeMorph(workingBundle, morph01);
    }, [morph01, workingBundle]);

    useEffect(() => {
        if (!workingBundle) return;
        try {
            chopVrmParts(workingBundle, {
                chopHead: chopHead || Boolean(customHeadScene),
                neckCutOffsetM,
                chopHands: chopHands || Boolean(customHandScene),
                wristCutOffsetM,
            });
            if (customHeadScene) {
                graftHeadToVrm(workingBundle, customHeadScene, {
                    autoFit: true,
                    scale: headScale,
                    offset: [0, headOffsetY, headOffsetZ],
                    turnSteps: headTurnSteps,
                });
            } else {
                workingBundle.scene.traverse((o) => {
                    if ((o as THREE.Bone).isBone) {
                        for (const c of [...o.children]) {
                            if (c.userData?.__kolmoGraftedPart === "head") {
                                o.remove(c);
                                disposeObjectTree(c);
                            }
                        }
                    }
                });
            }

            if (customHandScene) {
                graftHandsToVrm(workingBundle, customHandScene, undefined, {
                    autoFit: true,
                    sourceSide: handSourceSide,
                    scale: handScale,
                });
            } else {
                workingBundle.scene.traverse((o) => {
                    if ((o as THREE.Bone).isBone) {
                        for (const c of [...o.children]) {
                            if (c.userData?.__kolmoGraftedPart === "hand") {
                                o.remove(c);
                                disposeObjectTree(c);
                            }
                        }
                    }
                });
            }
            setArkitMeshes(discoverArkitMorphMeshes(workingBundle.scene));
            setSurgeryTick((t) => t + 1);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : String(err));
        }
    }, [
        chopHands,
        chopHead,
        customHandScene,
        customHeadScene,
        handScale,
        handSourceSide,
        headOffsetY,
        headOffsetZ,
        headScale,
        headTurnSteps,
        neckCutOffsetM,
        workingBundle,
        wristCutOffsetM,
    ]);

    const activeWardrobeLayers = useMemo<WardrobeLayerSpec[]>(() => {
        return wardrobeItems
            .filter((item) => item.enabled)
            .map((item) => ({
                id: item.id,
                slot: item.slot,
                preset: item.preset,
                colorHex: item.colorHex,
                scene: item.scene,
                snugMm: item.snugMm,
                sizeMul: item.sizeMul,
                widthMul: item.widthMul,
                offset: [0, item.offsetY, item.offsetZ] as const,
                turnSteps: item.turnSteps,
            }));
    }, [wardrobeItems]);

    const dressedBundle = useMemo<KolmoAssetBundle | null>(() => {
        if (!workingBundle || activeWardrobeLayers.length === 0) return null;
        try {
            return fitWardrobeToPersonBundle(workingBundle, activeWardrobeLayers, { maskOccludedBody });
        } catch (err) {
            console.error("[CharacterMaker] Wardrobe fit failed:", err);
            return null;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeWardrobeLayers, maskOccludedBody, morph01, surgeryTick, workingBundle]);

    useStrictModeDispose(dressedBundle, disposeKhrBundle);

    const displayBundle = dressedBundle ?? workingBundle;
    const displayArkitMeshes = useMemo<readonly THREE.Mesh[]>(() => {
        if (!displayBundle) return arkitMeshes;
        return dressedBundle ? discoverArkitMorphMeshes(dressedBundle.scene) : arkitMeshes;
    }, [arkitMeshes, displayBundle, dressedBundle]);

    // Expression weights only touch morph influences; never re-run chop + graft (~150 ms) per slider tick
    useEffect(() => {
        if (!displayBundle || displayArkitMeshes.length === 0) return;
        applyArkitBlendshapes(displayBundle, arkitWeights);
        displayBundle.scene.userData.__kolmoArkitAutoIdle = arkitAutoIdle;
    }, [arkitAutoIdle, arkitWeights, displayArkitMeshes, displayBundle]);

    const handleLoadVrmFile = useCallback(async (file: File) => {
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const baked = await bakeGateAssetGlb(bytes, { kind: "character" });
            setUploadedVrm(baked.bundle);
            setUploadedVrmName(file.name);
            setStatusMsg(`Loaded VRM: ${file.name}`);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : String(err));
        }
    }, []);

    const handleLoadHeadFile = useCallback(async (file: File) => {
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const preview = await loadRawGatePreview(bytes);
            setCustomHeadScene(preview.scene);
            setCustomHeadName(file.name);
            setChopHead(true);
            setFocusHead(true);
            setStatusMsg(`Attached head: ${file.name}`);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : String(err));
        }
    }, []);

    const handleLoadHandFile = useCallback(async (file: File) => {
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const preview = await loadRawGatePreview(bytes);
            setCustomHandScene(preview.scene);
            setCustomHandName(file.name);
            setChopHands(true);
            setStatusMsg(`Attached hands (mirrored L/R): ${file.name}`);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : String(err));
        }
    }, []);

    const handleLoadBuiltinHead = useCallback(async (id: string, label: string, url: string) => {
        try {
            setLoadingHeadId(id);
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Could not fetch ${url} (${res.status})`);
            const bytes = new Uint8Array(await res.arrayBuffer());
            const preview = await loadRawGatePreview(bytes);
            setCustomHeadScene(preview.scene);
            setCustomHeadName(`${label} (ARKit 52)`);
            setChopHead(true);
            setFocusHead(true);
            setStatusMsg(`Attached ${label} head with 52 ARKit blendshapes`);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : String(err));
        } finally {
            setLoadingHeadId("");
        }
    }, []);
    const handleLoadGarmentFiles = useCallback(async (files: FileList | File[]) => {
        const list = Array.from(files);
        if (list.length === 0) return;
        const added: WardrobeItemState[] = [];
        const errors: string[] = [];
        for (const file of list) {
            try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const preview = await loadRawGatePreview(bytes);
                const id = `garment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
                added.push({
                    id,
                    name: file.name.replace(/\.(glb|vrm)$/i, ""),
                    enabled: true,
                    slot: guessSlotFromFilename(file.name),
                    scene: preview.scene,
                    snugMm: 4.5,
                    sizeMul: 1.0,
                    widthMul: 1.0,
                    offsetY: 0,
                    offsetZ: 0,
                    turnSteps: 0,
                });
            } catch (err) {
                errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        if (added.length > 0) {
            setWardrobeItems((prev) => [...prev, ...added]);
            setExpandedGarmentId(added[added.length - 1]!.id);
            setStatusMsg(
                errors.length > 0
                    ? `Bound ${added.length} garment(s); ${errors.length} failed (${errors[0]})`
                    : `Bound ${added.length} garment(s) via BVH wardrobe fitter.`,
            );
        } else if (errors.length > 0) {
            setStatusMsg(errors[0]!);
        }
    }, []);

    const handleAddPresetGarment = useCallback((preset: GarmentPresetId, label: string, slot: GarmentSlot) => {
        const id = `preset-${preset}-${Date.now().toString(36)}`;
        setWardrobeItems((prev) => [
            ...prev,
            {
                id,
                name: label,
                enabled: true,
                slot,
                preset,
                colorHex: slot === "bottom" ? "#3b4f68" : slot === "jacket" ? "#2e353d" : "#4b7f6e",
                snugMm: 4.5,
                sizeMul: 1.0,
                widthMul: 1.0,
                offsetY: 0,
                offsetZ: 0,
                turnSteps: 0,
            },
        ]);
        setExpandedGarmentId(id);
        setStatusMsg(`Added ${label} (${slot}).`);
    }, []);

    const updateGarmentItem = useCallback((id: string, patch: Partial<WardrobeItemState>) => {
        setWardrobeItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    }, []);

    const removeGarmentItem = useCallback((id: string) => {
        setWardrobeItems(prev => prev.filter(item => item.id !== id));
        setExpandedGarmentId((cur) => (cur === id ? "" : cur));
    }, []);

    const handleExportGlb = useCallback(async () => {
        if (!displayBundle) return;
        try {
            const glb = await exportPersonBundleToKhrGlb(displayBundle);
            const url = URL.createObjectURL(new Blob([glb], { type: "model/gltf-binary" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `vrm_body_${Math.round(morph01 * 100)}${wardrobeItems.length > 0 ? "_dressed" : ""}.glb`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : String(err));
        }
    }, [displayBundle, morph01, wardrobeItems.length]);

    const archetypeLabel =
        morph01 < 0.25 ? "Lithe" : morph01 > 0.75 ? "Heavy" : "Base VRM";

    return (
        <div className="kolmo-modal-overlay">
            <div className="kolmo-char-studio">
                <input
                    ref={vrmInputRef}
                    type="file"
                    accept=".vrm,.glb,model/gltf-binary"
                    hidden
                    onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void handleLoadVrmFile(f);
                    }}
                />
                <input
                    ref={headInputRef}
                    type="file"
                    accept=".glb,.vrm,model/gltf-binary"
                    hidden
                    onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void handleLoadHeadFile(f);
                    }}
                />
                <input
                    ref={handInputRef}
                    type="file"
                    accept=".glb,.vrm,model/gltf-binary"
                    hidden
                    onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void handleLoadHandFile(f);
                    }}
                />
                <input
                    ref={garmentInputRef}
                    type="file"
                    accept=".glb,.vrm,model/gltf-binary"
                    multiple
                    hidden
                    onChange={(e) => {
                        const files = e.target.files;
                        if (files && files.length > 0) void handleLoadGarmentFiles(files);
                        e.target.value = "";
                    }}
                />

                <div className="kolmo-char-viewport">
                    {displayBundle ? (
                        <Canvas renderer={{ shadows: true }} camera={{ fov: 40, near: 0.05, far: 40 }}>
                            <CharacterViewport
                                bundle={displayBundle}
                                clipMode={clipMode}
                                focusHead={focusHead}
                                arkitWeights={arkitWeights}
                                arkitAutoIdle={arkitAutoIdle}
                                arkitMeshes={displayArkitMeshes}
                            />
                        </Canvas>
                    ) : (
                        <div style={{ display: "grid", placeItems: "center", height: "100%", color: "#c5d6cb" }}>
                            Loading VRM skeleton…
                        </div>
                    )}
                    <div className="kolmo-char-viewbar">
                        {(["idle", "walk", "tpose"] as const).map((m) => (
                            <button
                                key={m}
                                type="button"
                                className={clipMode === m ? "is-active" : ""}
                                onClick={() => setClipMode(m)}
                            >
                                {m === "tpose" ? "T-Pose" : m === "walk" ? "Walk" : "Idle"}
                            </button>
                        ))}
                        <button
                            type="button"
                            className={focusHead ? "is-active" : ""}
                            onClick={() => setFocusHead((v) => !v)}
                        >
                            {focusHead ? "Full Body" : "Zoom Head"}
                        </button>
                    </div>
                </div>

                <aside className="kolmo-char-controls">
                    <header className="kolmo-dialog-header">
                        <h2>VRM Skeleton &amp; Head/Hand Graft</h2>
                        <button type="button" onClick={onClose} aria-label="Close">
                            <X size={16} />
                        </button>
                    </header>

                    <section className="kolmo-char-section">
                        <div className="kolmo-char-label-row">
                            <strong>VRM Skeleton ({uploadedVrmName || "tris.glb"})</strong>
                            <button type="button" onClick={() => vrmInputRef.current?.click()}>
                                <Upload size={13} /> Load .vrm / .glb
                            </button>
                        </div>
                    </section>

                    <section className="kolmo-char-section">
                        <div className="kolmo-char-label-row">
                            <strong>3-Archetype Body Morph ({archetypeLabel})</strong>
                            <span>{Math.round(morph01 * 100)}%</span>
                        </div>
                        <input
                            type="range"
                            aria-label="3-Archetype Body Blend"
                            min={0}
                            max={1}
                            step={0.01}
                            value={morph01}
                            onChange={(e) => setMorph01(e.target.valueAsNumber)}
                        />
                        <div className="kolmo-char-pills">
                            <button type="button" className={morph01 === 0 ? "is-active" : ""} onClick={() => setMorph01(0)}>
                                Lithe (0.0)
                            </button>
                            <button type="button" className={morph01 === 0.5 ? "is-active" : ""} onClick={() => setMorph01(0.5)}>
                                Base (0.5)
                            </button>
                            <button type="button" className={morph01 === 1 ? "is-active" : ""} onClick={() => setMorph01(1)}>
                                Heavy (1.0)
                            </button>
                        </div>
                    </section>

                    <section className="kolmo-char-section">
                        <div className="kolmo-char-label-row">
                            <strong>Head Socket (J_Bip_C_Head)</strong>
                            <label className="kolmo-char-check">
                                <input
                                    type="checkbox"
                                    checked={chopHead || Boolean(customHeadScene)}
                                    onChange={(e) => {
                                        setChopHead(e.target.checked);
                                        if (!e.target.checked) {
                                            setCustomHeadScene(null);
                                            setCustomHeadName("");
                                        }
                                    }}
                                />
                                <Scissors size={13} /> Chop Head
                            </label>
                        </div>
                        <div className="kolmo-char-pills">
                            {BUILTIN_ARKIT_HEADS.map((h) => (
                                <button
                                    key={h.id}
                                    type="button"
                                    disabled={loadingHeadId === h.id}
                                    className={customHeadName.startsWith(h.label) ? "is-active" : ""}
                                    onClick={() => void handleLoadBuiltinHead(h.id, h.label, h.url)}
                                >
                                    {loadingHeadId === h.id ? `${h.label}…` : h.label}
                                </button>
                            ))}
                            <button type="button" onClick={() => headInputRef.current?.click()}>
                                <Upload size={13} /> {customHeadName || "Custom .glb"}
                            </button>
                            {customHeadScene ? (
                                <button
                                    type="button"
                                    title="Rotate head 90°"
                                    onClick={() => setHeadTurnSteps((s) => (s + 1) % 4)}
                                >
                                    <RotateCw size={13} /> 90°
                                </button>
                            ) : null}
                        </div>
                        {(chopHead || customHeadScene) ? (
                            <div className="kolmo-char-sliders">
                                <label>
                                    <span>Neck Cut Plane ({neckCutOffsetM >= 0 ? "+" : ""}{(neckCutOffsetM * 100).toFixed(1)} cm)</span>
                                    <input
                                        type="range"
                                        min={-0.07}
                                        max={0.05}
                                        step={0.002}
                                        value={neckCutOffsetM}
                                        onChange={(e) => setNeckCutOffsetM(e.target.valueAsNumber)}
                                    />
                                </label>
                                {customHeadScene ? (
                                    <>
                                        <label>
                                            <span>Head Scale ({headScale.toFixed(2)})</span>
                                            <input
                                                type="range"
                                                min={0.5}
                                                max={1.8}
                                                step={0.02}
                                                value={headScale}
                                                onChange={(e) => setHeadScale(e.target.valueAsNumber)}
                                            />
                                        </label>
                                        <label>
                                            <span>Height Y ({headOffsetY.toFixed(3)} m)</span>
                                            <input
                                                type="range"
                                                min={-0.12}
                                                max={0.12}
                                                step={0.004}
                                                value={headOffsetY}
                                                onChange={(e) => setHeadOffsetY(e.target.valueAsNumber)}
                                            />
                                        </label>
                                        <label>
                                            <span>Depth Z ({headOffsetZ.toFixed(3)} m)</span>
                                            <input
                                                type="range"
                                                min={-0.1}
                                                max={0.1}
                                                step={0.004}
                                                value={headOffsetZ}
                                                onChange={(e) => setHeadOffsetZ(e.target.valueAsNumber)}
                                            />
                                        </label>
                                    </>
                                ) : null}
                            </div>
                        ) : null}
                    </section>

                    {hasArkitHead ? (
                        <section className="kolmo-char-section">
                            <div className="kolmo-char-label-row">
                                <strong>ARKit 52 Expressions</strong>
                                <label className="kolmo-char-check">
                                    <input
                                        type="checkbox"
                                        checked={arkitAutoIdle}
                                        onChange={(e) => setArkitAutoIdle(e.target.checked)}
                                    />
                                    Live Blink/Gaze
                                </label>
                            </div>
                            <div className="kolmo-char-pills">
                                {ARKIT_PRESET_LABELS.map((p) => (
                                    <button
                                        key={p.id}
                                        type="button"
                                        className={arkitPreset === p.id ? "is-active" : ""}
                                        onClick={() => {
                                            setArkitPreset(p.id);
                                            setArkitWeights({ ...ARKIT_EXPRESSION_PRESETS[p.id] });
                                        }}
                                    >
                                        {p.label}
                                    </button>
                                ))}
                            </div>
                            <div className="kolmo-char-sliders">
                                <label>
                                    <span>Jaw Open ({Math.round((arkitWeights.jawOpen ?? 0) * 100)}%)</span>
                                    <input
                                        type="range"
                                        min={0}
                                        max={1}
                                        step={0.02}
                                        value={arkitWeights.jawOpen ?? 0}
                                        onChange={(e) => {
                                            const v = e.target.valueAsNumber;
                                            setArkitWeights((w) => ({ ...w, jawOpen: v }));
                                        }}
                                    />
                                </label>
                                <label>
                                    <span>Smile ({Math.round(((arkitWeights.mouthSmileLeft ?? 0) + (arkitWeights.mouthSmileRight ?? 0)) * 50)}%)</span>
                                    <input
                                        type="range"
                                        min={0}
                                        max={1}
                                        step={0.02}
                                        value={((arkitWeights.mouthSmileLeft ?? 0) + (arkitWeights.mouthSmileRight ?? 0)) * 0.5}
                                        onChange={(e) => {
                                            const v = e.target.valueAsNumber;
                                            setArkitWeights((w) => ({ ...w, mouthSmileLeft: v, mouthSmileRight: v }));
                                        }}
                                    />
                                </label>
                                <label>
                                    <span>Eye Blink ({Math.round(((arkitWeights.eyeBlinkLeft ?? 0) + (arkitWeights.eyeBlinkRight ?? 0)) * 50)}%)</span>
                                    <input
                                        type="range"
                                        min={0}
                                        max={1}
                                        step={0.02}
                                        value={((arkitWeights.eyeBlinkLeft ?? 0) + (arkitWeights.eyeBlinkRight ?? 0)) * 0.5}
                                        onChange={(e) => {
                                            const v = e.target.valueAsNumber;
                                            setArkitWeights((w) => ({ ...w, eyeBlinkLeft: v, eyeBlinkRight: v }));
                                        }}
                                    />
                                </label>
                                <label>
                                    <span>Tongue Out ({Math.round((arkitWeights.tongueOut ?? 0) * 100)}%)</span>
                                    <input
                                        type="range"
                                        min={0}
                                        max={1}
                                        step={0.02}
                                        value={arkitWeights.tongueOut ?? 0}
                                        onChange={(e) => {
                                            const v = e.target.valueAsNumber;
                                            setArkitWeights((w) => ({ ...w, tongueOut: v }));
                                        }}
                                    />
                                </label>
                            </div>
                        </section>
                    ) : null}

                    <section className="kolmo-char-section">
                        <div className="kolmo-char-label-row">
                            <strong>Wrist Sockets (L / R Hands)</strong>
                            <label className="kolmo-char-check">
                                <input
                                    type="checkbox"
                                    checked={chopHands || Boolean(customHandScene)}
                                    onChange={(e) => {
                                        setChopHands(e.target.checked);
                                        if (!e.target.checked) {
                                            setCustomHandScene(null);
                                            setCustomHandName("");
                                        }
                                    }}
                                />
                                <Scissors size={13} /> Chop Hands
                            </label>
                        </div>
                        <div className="kolmo-char-pills">
                            <button type="button" onClick={() => handInputRef.current?.click()}>
                                <Upload size={13} /> {customHandName || "Attach Hand .glb (Mirrors L/R)"}
                            </button>
                            {customHandScene ? (
                                <button
                                    type="button"
                                    onClick={() => setHandSourceSide((s) => (s === "left" ? "right" : "left"))}
                                >
                                    Src: {handSourceSide.toUpperCase()}
                                </button>
                            ) : null}
                        </div>
                        {(chopHands || customHandScene) ? (
                            <div className="kolmo-char-sliders">
                                <label>
                                    <span>Wrist Cut Plane ({(wristCutOffsetM * 100).toFixed(1)} cm)</span>
                                    <input
                                        type="range"
                                        min={-0.06}
                                        max={0.04}
                                        step={0.002}
                                        value={wristCutOffsetM}
                                        onChange={(e) => setWristCutOffsetM(e.target.valueAsNumber)}
                                    />
                                </label>
                                {customHandScene ? (
                                    <label>
                                        <span>Hand Scale ({handScale.toFixed(2)})</span>
                                        <input
                                            type="range"
                                            min={0.5}
                                            max={1.8}
                                            step={0.02}
                                            value={handScale}
                                            onChange={(e) => setHandScale(e.target.valueAsNumber)}
                                        />
                                    </label>
                                ) : null}
                            </div>
                        ) : null}
                    </section>

                    <section className="kolmo-char-section">
                        <div className="kolmo-char-label-row">
                            <strong><Shirt size={13} /> Wardrobe &amp; Clothes ({wardrobeItems.filter((i) => i.enabled).length}/{wardrobeItems.length})</strong>
                            <label className="kolmo-char-check">
                                <input
                                    type="checkbox"
                                    checked={maskOccludedBody}
                                    onChange={(e) => setMaskOccludedBody(e.target.checked)}
                                />
                                Mask Body
                            </label>
                        </div>
                        <div className="kolmo-char-pills">
                            <button type="button" onClick={() => garmentInputRef.current?.click()}>
                                <Upload size={13} /> Load Clothes (.glb, multi)
                            </button>
                            {GARMENT_PRESETS.map((p) => (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => handleAddPresetGarment(p.id, p.label, p.slot)}
                                >
                                    + {p.label}
                                </button>
                            ))}
                        </div>
                        {wardrobeItems.length > 0 ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                                {wardrobeItems.map((item) => {
                                    const expanded = expandedGarmentId === item.id;
                                    return (
                                        <div
                                            key={item.id}
                                            style={{
                                                border: "1px solid rgba(160, 200, 170, 0.2)",
                                                borderRadius: 6,
                                                padding: "6px 8px",
                                                background: "rgba(0, 0, 0, 0.2)",
                                            }}
                                        >
                                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                                <label className="kolmo-char-check" style={{ flex: 1, minWidth: 0 }}>
                                                    <input
                                                        type="checkbox"
                                                        checked={item.enabled}
                                                        onChange={(e) => updateGarmentItem(item.id, { enabled: e.target.checked })}
                                                    />
                                                    <span
                                                        style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer" }}
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            setExpandedGarmentId(expanded ? "" : item.id);
                                                        }}
                                                    >
                                                        {item.name}
                                                    </span>
                                                </label>
                                                <select
                                                    aria-label={`${item.name} slot`}
                                                    value={item.slot}
                                                    onChange={(e) => updateGarmentItem(item.id, { slot: e.target.value as GarmentSlot })}
                                                    style={{ fontSize: 11, background: "#18231d", color: "#e6f2ea", border: "1px solid rgba(160,200,170,0.28)", borderRadius: 4, padding: "2px 4px" }}
                                                >
                                                    {GARMENT_SLOTS.map((s) => (
                                                        <option key={s} value={s}>{s}</option>
                                                    ))}
                                                </select>
                                                <button
                                                    type="button"
                                                    title="Rotate 90°"
                                                    onClick={() => updateGarmentItem(item.id, { turnSteps: (item.turnSteps + 1) % 4 })}
                                                >
                                                    <RotateCw size={12} />
                                                </button>
                                                <button
                                                    type="button"
                                                    title="Remove garment"
                                                    onClick={() => removeGarmentItem(item.id)}
                                                >
                                                    <Trash2 size={12} />
                                                </button>
                                            </div>
                                            {expanded ? (
                                                <div className="kolmo-char-sliders" style={{ marginTop: 6 }}>
                                                    <label>
                                                        <span>Clearance ({item.snugMm.toFixed(1)} mm)</span>
                                                        <input
                                                            type="range"
                                                            min={0}
                                                            max={25}
                                                            step={0.5}
                                                            value={item.snugMm}
                                                            onChange={(e) => updateGarmentItem(item.id, { snugMm: e.target.valueAsNumber })}
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>Size ({item.sizeMul.toFixed(2)}×)</span>
                                                        <input
                                                            type="range"
                                                            min={0.6}
                                                            max={1.5}
                                                            step={0.02}
                                                            value={item.sizeMul}
                                                            onChange={(e) => updateGarmentItem(item.id, { sizeMul: e.target.valueAsNumber })}
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>Width ({item.widthMul.toFixed(2)}×)</span>
                                                        <input
                                                            type="range"
                                                            min={0.6}
                                                            max={1.5}
                                                            step={0.02}
                                                            value={item.widthMul}
                                                            onChange={(e) => updateGarmentItem(item.id, { widthMul: e.target.valueAsNumber })}
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>Height Y ({item.offsetY.toFixed(3)} m)</span>
                                                        <input
                                                            type="range"
                                                            min={-0.15}
                                                            max={0.15}
                                                            step={0.005}
                                                            value={item.offsetY}
                                                            onChange={(e) => updateGarmentItem(item.id, { offsetY: e.target.valueAsNumber })}
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>Depth Z ({item.offsetZ.toFixed(3)} m)</span>
                                                        <input
                                                            type="range"
                                                            min={-0.15}
                                                            max={0.15}
                                                            step={0.005}
                                                            value={item.offsetZ}
                                                            onChange={(e) => updateGarmentItem(item.id, { offsetZ: e.target.valueAsNumber })}
                                                        />
                                                    </label>
                                                </div>
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </div>
                        ) : null}
                    </section>

                    {statusMsg ? <p className="kolmo-note">{statusMsg}</p> : null}

                    <footer className="kolmo-dialog-footer">
                        <button type="button" disabled={!displayBundle} onClick={() => void handleExportGlb()}>
                            <Download size={15} /> Export .glb
                        </button>
                        <button
                            type="button"
                            disabled={!displayBundle}
                            className="kolmo-char-play-btn"
                            onClick={() => displayBundle && onApplyAndPlay(cloneKolmoBundle(displayBundle))}
                        >
                            <Play size={15} /> Apply &amp; Play
                        </button>
                    </footer>
                </aside>
            </div>
        </div>
    );
}
