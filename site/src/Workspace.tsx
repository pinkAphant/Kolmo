import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, useFrame } from "@react-three/fiber";
import {
    Building2,
    Car,
    ChevronRight,
    Crosshair,
    FolderUp,
    Library,
    PersonStanding,
    Plane,
    Play,
    Plus,
    Sailboat,
    Settings,
    Users,
    type LucideIcon,
} from "lucide-react";
import * as THREE from "three";
import { terrainMesh } from "@khr3/world";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { disposeObjectTree } from "../../src/cad/dispose.ts";
import { bakeGateAssetGlb, loadRawGatePreview, type GateBakeResult } from "../../src/gate.ts";
import { Game } from "../../src/Game.tsx";
import trisUrl from "../../tris.glb?url";
import { configureSharedKtx2Renderer } from "../../src/cad/khr/loader.ts";
import { possessionPhase } from "../../src/ecs/possessionGate.ts";
import { createKolmoRoadTexture } from "../../src/textures.ts";
import { ISLAND, ISLAND_CENTER, roadOnIsland } from "./island.ts";
import { PlayWorld } from "./PlayWorld.tsx";
import { MobileHud } from "./MobileHud.tsx";
import "./workspace.css";

type Tab = "world" | "workshop";
type Surface = "menu" | "playing" | "library" | "gate" | "maker";

interface LibraryItem {
    readonly id: string;
    readonly name: string;
    readonly bytes: number;
    readonly issues: readonly string[];
    readonly valid: boolean;
}

const MARK = { size: 22, strokeWidth: 1.6, "aria-hidden": true } as const;

const MAKERS: readonly {
    readonly id: string;
    readonly label: string;
    readonly blurb: string;
    readonly Icon: LucideIcon;
}[] = [
    { id: "garage", label: "Automotive", blurb: "Cars, trucks, and anything on wheels.", Icon: Car },
    { id: "character", label: "Character", blurb: "Bodies, faces, and outfits.", Icon: PersonStanding },
    { id: "aviation", label: "Aerial", blurb: "Planes, drones, and rotorcraft.", Icon: Plane },
    { id: "marine", label: "Marina", blurb: "Boats and amphibious craft.", Icon: Sailboat },
    { id: "architecture", label: "Architecture", blurb: "Buildings, rooms, and props.", Icon: Building2 },
    { id: "equipment", label: "Equipment", blurb: "Tools and gear.", Icon: Crosshair },
];

function MenuLand(): React.JSX.Element {
    const land = useMemo(() => {
        const built = terrainMesh(ISLAND);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(built.positions, 3));
        geo.setIndex(new THREE.BufferAttribute(built.indices, 1));
        geo.computeVertexNormals();
        return geo;
    }, []);
    const road = useMemo(() => {
        const ribbon = roadOnIsland();
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(ribbon.positions, 3));
        geo.setAttribute("uv", new THREE.BufferAttribute(ribbon.uvs, 2));
        geo.setIndex(Array.from(ribbon.indices));
        geo.computeVertexNormals();
        return geo;
    }, []);
    const roadMap = useMemo(() => createKolmoRoadTexture(true), []);
    const angle = useRef(0);
    useFrame(({ camera }, dt) => {
        angle.current += dt * 0.04;
        const [cx, , cz] = ISLAND_CENTER;
        camera.position.set(cx + Math.sin(angle.current) * 90, 42, cz + Math.cos(angle.current) * 70);
        camera.lookAt(cx, 4, cz);
    });
    return (
        <group>
            <ambientLight intensity={0.7} />
            <directionalLight position={[40, 70, 20]} intensity={1.3} />
            <mesh geometry={land}>
                <meshLambertMaterial color="#5d6b52" />
            </mesh>
            <mesh geometry={road}>
                <meshBasicMaterial map={roadMap} />
            </mesh>
        </group>
    );
}

function Workspace(): React.JSX.Element {
    const [tab, setTab] = useState<Tab>("world");
    const [surface, setSurface] = useState<Surface>("menu");
    const [maker, setMaker] = useState(MAKERS[0]!.id);
    const [library, setLibrary] = useState<LibraryItem[]>([]);
    const [gate, setGate] = useState<LibraryItem | null>(null);
    const [notice, setNotice] = useState("");
    const [character, setCharacter] = useState<KolmoAssetBundle | null>(null);
    const [joinCode, setJoinCode] = useState("");
    const [context, setContext] = useState<"foot" | "driving">("foot");
    /** 0 until the first world starts. Each new world gets a new key, so Continue keeps the old one. */
    const [session, setSession] = useState(0);
    const fileRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        document.documentElement.dataset.kolmoMenuOpen = surface === "playing" ? "false" : "true";
        if (surface !== "playing" && document.pointerLockElement) document.exitPointerLock();
        return () => {
            document.documentElement.dataset.kolmoMenuOpen = "false";
        };
    }, [surface]);

    useEffect(() => {
        if (surface !== "playing") return;
        let frame = 0;
        const tick = (): void => {
            frame = requestAnimationFrame(tick);
            const phase = possessionPhase();
            const next = phase === "driving" || phase === "seated" ? "driving" : "foot";
            setContext((current) => (current === next ? current : next));
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [surface]);

    const admit = async (bytes: Uint8Array, name: string): Promise<GateBakeResult> => {
        const preview = await loadRawGatePreview(bytes);
        const kind = preview.boneCount >= 12 ? "character" : "prop";
        disposeObjectTree(preview.scene, { disposeTextures: true });
        const baked = await bakeGateAssetGlb(bytes, { kind });
        const item: LibraryItem = {
            id: `asset-${Date.now().toString(36)}`,
            name,
            bytes: baked.glb.byteLength,
            issues: [],
            valid: true,
        };
        setLibrary((items) => [item, ...items.filter((entry) => entry.name !== name)]);
        if (baked.kind === "character") setCharacter(baked.bundle);
        setNotice(
            baked.kind === "character"
                ? `${name} added as your character (${baked.sizeM[1].toFixed(2)} m tall).`
                : `${name} added to your library.`,
        );
        return baked;
    };

    const openFile = async (file: File): Promise<void> => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const name = file.name.replace(/\.glb$/i, "");
        try {
            await admit(bytes, name);
            setGate({
                id: `${name}-${Date.now()}`,
                name,
                bytes: bytes.byteLength,
                issues: [],
                valid: true,
            });
            setSurface("gate");
        } catch (err) {
            setGate({
                id: "rejected",
                name: file.name,
                bytes: bytes.byteLength,
                issues: [err instanceof Error ? err.message : String(err)],
                valid: false,
            });
            setSurface("gate");
        }
    };

    useEffect(() => {
        if (character) return;
        let cancel = false;
        void (async () => {
            try {
                // The KTX2 transcoder must know the GPU's formats before the first load.
                const probe = new THREE.WebGLRenderer();
                configureSharedKtx2Renderer(probe);
                probe.dispose();
                probe.forceContextLoss();
                const res = await fetch(trisUrl);
                if (!res.ok) return;
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (cancel) return;
                await admit(bytes, "tris");
            } catch (err) {
                if (!cancel) setNotice(err instanceof Error ? err.message : String(err));
            }
        })();
        return () => {
            cancel = true;
        };
    }, [character]);

    const activeMaker = MAKERS.find((item) => item.id === maker) ?? MAKERS[0]!;

    return (
        <div className="kolmo-root">
            <input
                ref={fileRef}
                type="file"
                accept=".glb,model/gltf-binary"
                hidden
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void openFile(file);
                }}
            />
            {session > 0 ? (
                <div className="kolmo-canvas-stage" style={surface === "playing" ? undefined : { pointerEvents: "none" }}>
                    <Game
                        key={session}
                        paused={surface !== "playing"}
                        overlay={surface === "playing" ? <MobileHud context={context} onOpenMenu={() => setSurface("menu")} /> : null}
                    >
                        <PlayWorld character={character} />
                    </Game>
                </div>
            ) : (
                <div className="kolmo-canvas-stage">
                    <Canvas camera={{ fov: 48, near: 0.1, far: 2000, position: [0, 42, 80] }}>
                        <color attach="background" args={["#7f9aab"]} />
                        <MenuLand />
                    </Canvas>
                </div>
            )}

            {surface === "menu" ? (
                <div className="kolmo-menu-shell">
                    <header className="kolmo-brand-overlay">
                        <div>
                            <h1 className="kolmo-logo">KOLMO</h1>
                            <div className="kolmo-world-tag">HOME ISLAND</div>
                        </div>
                        <div className="kolmo-wilderness-tag">THE SAME HEIGHTFIELD</div>
                    </header>
                    <section className={tab === "workshop" ? "kolmo-nav-sheet is-workshop" : "kolmo-nav-sheet"}>
                        <div className="kolmo-mode-pills" role="tablist">
                            <button type="button" role="tab" aria-selected={tab === "world"} className={tab === "world" ? "kolmo-pill is-active" : "kolmo-pill"} onClick={() => setTab("world")}>World</button>
                            <button type="button" role="tab" aria-selected={tab === "workshop"} className={tab === "workshop" ? "kolmo-pill is-active" : "kolmo-pill"} onClick={() => setTab("workshop")}>Workshop</button>
                        </div>
                        {tab === "world" ? (
                            <nav className="kolmo-world-actions">
                                <button type="button" className="kolmo-primary-row" onClick={() => { setSession((n) => n || 1); setSurface("playing"); }}>
                                    <span className="kolmo-row-label"><Play {...MARK} size={18} /> Continue</span>
                                    <ChevronRight {...MARK} size={18} />
                                </button>
                                <button type="button" className="kolmo-menu-row" onClick={() => { setSession((n) => n + 1); setSurface("playing"); }}>
                                    <Plus {...MARK} size={18} /> New world
                                </button>
                                <form className="kolmo-inline-drawer" onSubmit={(event) => { event.preventDefault(); setNotice(joinCode.trim() ? "Multiplayer isn't available yet." : ""); }}>
                                    <input value={joinCode} placeholder="Room code" aria-label="Room code" onChange={(event) => setJoinCode(event.target.value)} />
                                    <button type="submit"><Users {...MARK} size={16} /> Join</button>
                                </form>
                                {notice ? <p className="kolmo-note">{notice}</p> : null}
                                <button type="button" className="kolmo-menu-row" onClick={() => setSurface("library")}>
                                    <Library {...MARK} size={18} /> Library ({library.length})
                                </button>
                            </nav>
                        ) : (
                            <div className="kolmo-workshop-panel">
                                <div className="kolmo-card-grid">
                                    <button type="button" className="kolmo-workshop-card" onClick={() => fileRef.current?.click()}>
                                        <span className="kolmo-card-mark"><FolderUp {...MARK} /></span>
                                        <strong>Import GLB</strong>
                                        <small>Asset gate</small>
                                    </button>
                                    <button type="button" className="kolmo-workshop-card" onClick={() => setSurface("library")}>
                                        <span className="kolmo-card-mark"><Library {...MARK} /></span>
                                        <strong>Library</strong>
                                        <small>{library.length} admitted</small>
                                    </button>
                                    {MAKERS.map((item) => (
                                        <button key={item.id} type="button" className="kolmo-workshop-card" onClick={() => { setMaker(item.id); setSurface("maker"); }}>
                                            <span className="kolmo-card-mark"><item.Icon {...MARK} /></span>
                                            <strong>{item.label}</strong>
                                            <small>{item.blurb}</small>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        <footer className="kolmo-sheet-footer"><span className="kolmo-row-label"><Settings {...MARK} size={14} /> Settings</span><span>KOLMO</span></footer>
                    </section>
                </div>
            ) : null}

            {surface === "gate" && gate ? (
                <div className="kolmo-modal-overlay">
                    <div className="kolmo-gate-dialog">
                        <header className="kolmo-dialog-header">
                            <h2>{gate.name}.glb</h2>
                            <button type="button" onClick={() => setSurface("menu")}>Close</button>
                        </header>
                        <p className={gate.valid ? "kolmo-gate-ok" : "kolmo-gate-bad"}>
                            {gate.valid ? "Ready to save." : "This model has problems to fix before it can be saved."}
                        </p>
                        <p className="kolmo-note">{(gate.bytes / 1024).toFixed(1)} KB</p>
                        {gate.issues.length > 0 ? <ul>{gate.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul> : null}
                        <footer className="kolmo-dialog-footer">
                            <button type="button" disabled={!gate.valid} onClick={() => { setLibrary((items) => [gate, ...items]); setSurface("library"); }}>Save to library</button>
                        </footer>
                    </div>
                </div>
            ) : null}

            {surface === "library" ? (
                <div className="kolmo-modal-overlay">
                    <div className="kolmo-gate-dialog">
                        <header className="kolmo-dialog-header">
                            <h2>Library</h2>
                            <button type="button" onClick={() => setSurface("menu")}>Back</button>
                        </header>
                        {library.length === 0 ? <p className="kolmo-note">Nothing here yet. Import a model to add it.</p> : (
                            <ul>{library.map((item) => <li key={item.id}>{item.name} · {(item.bytes / 1024).toFixed(1)} KB</li>)}</ul>
                        )}
                    </div>
                </div>
            ) : null}

            {surface === "maker" ? (
                <div className="kolmo-modal-overlay">
                    <div className="kolmo-gate-dialog">
                        <header className="kolmo-dialog-header">
                            <h2 className="kolmo-row-label"><activeMaker.Icon {...MARK} /> {activeMaker.label}</h2>
                            <button type="button" onClick={() => setSurface("menu")}>Back</button>
                        </header>
                        <p className="kolmo-note">{activeMaker.blurb}</p>
                        <footer className="kolmo-dialog-footer">
                            <button type="button" onClick={() => setSurface("playing")}>Test</button>
                        </footer>
                    </div>
                </div>
            ) : null}
        </div>
    );
}

const mountNode = document.getElementById("root");
if (!mountNode) throw new Error("Missing #root");
createRoot(mountNode).render(<Workspace />);
