/// <reference types="vite/client" />
import { WorldDisplay, displays, initialDisplay } from "./WorldDisplay.tsx";
import type { RasterMode } from "../../src/raster.ts";
import {projectLink,linkProject} from "./workshopCloud.ts";
import { lazy, Suspense } from 'react';

import { assetName } from "../../src/assetDomains.ts";
import { domainName, recipes } from "./catalog.ts";
import type { AssetDomain } from "../../src/assetDomains.ts";
import { WORKSTATIONS } from '../../src/workstation.ts';
const WorkshopStation=lazy(()=>import('./WorkshopStation.tsx').then(m=>({default:m.WorkshopStation})));
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, useFrame } from "@react-three/fiber";
import {
    Building2,
    Cylinder,
    Car,
    ChevronRight,
    Crosshair,
    FolderUp,
    Library,
    PersonStanding,
    Plane,
    Route,
    Play,
    Plus,
    Sailboat,
    Settings,
    Users,
    Tv,
    type LucideIcon,
} from "lucide-react";
import * as THREE from "three";
import { terrainMesh } from "@khr3/world";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import type { ProjectAsset } from "../../src/projectAssets.ts";
import type { AssetLease } from "./AssetGpuCache.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";

import { admitGameAsset } from "../../src/gate.ts";
import { Game } from "../../src/Game.tsx";
import { useStrictModeDispose } from "../../src/playContext.ts";
import { fitWardrobeToPersonBundle } from "../../src/people/index.ts";
const starterGlbModules = import.meta.glob(["../../crash-test-dummy.glb", "../crash-test-dummy.glb"], { query: "?url", import: "default" });
import { configureSharedKtx2Renderer } from "@khr3/core/bundle";
import { WorldProvider, useTrait, useActions } from "koota/react";
import { WorldSessionTrait, kolmoWorld } from "../../src/ecs/index.ts";
import { createKolmoRoadTexture } from "../../src/textures.ts";
import { createOceanGridGeometry, createOceanMaterial } from "../../src/OceanWater.tsx";
import { WaveField, createWaveSpectrum } from "../../src/water/index.ts";
import { ISLAND, SEA_LEVEL_M, roadOnIsland, surfaceAt } from "./island.ts";
import { libraryActions, type LibraryItem } from "./libraryState.ts";
import { Daylight, IslandGrove } from "./Scenery.tsx";
import { Wildy } from "./Wildy.tsx";
import { createSoundtrack, Soundtrack, AudioSettings } from "./Soundtrack.tsx";
import { createExpedition } from "./expedition.ts";
import { TrailHud } from "./TrailHud.tsx";
import { PlayWorld } from "./PlayWorld.tsx";
import { MobileHud } from "./MobileHud.tsx";
import { CharacterMaker } from "./CharacterMaker.tsx";
import { AssetLibrary, initialView } from "./AssetLibrary.tsx";
import { WorldHotbar, WorldInventory } from "./WorldInventory.tsx";
import { KolmoRoomClient } from "../../src/net/roomClient.ts";
import { createAssetVault, vaultIndex, vaultBytes, type VaultAssetEntry } from "../../src/vault/index.ts";
import { BusStop, createBroadcast, MangosteenTV, TVRemote } from "./MangosteenTV.tsx";
import "./workspace.css";

type Tab = "world" | "workshop";
type Surface = "tv" | "menu" | "playing" | "library" | "gate" | "maker";

const MARK = { size: 22, strokeWidth: 1.6, "aria-hidden": true } as const;

const MAKERS: readonly {
    readonly id: Exclude<AssetDomain, "unknown">;
    readonly blurb: string;
    readonly Icon: LucideIcon;
}[] = [
    { id: "garage", blurb: "Cars, trucks, and anything on wheels.", Icon: Car },
    { id: "character", blurb: "Bodies, faces, and outfits.", Icon: PersonStanding },
    { id: "aviation", blurb: "Planes, drones, and rotorcraft.", Icon: Plane },
    { id: "marine", blurb: "Boats and amphibious craft.", Icon: Sailboat },
    { id: "architecture", blurb: "Buildings, rooms, and props.", Icon: Building2 },
    { id: "props", blurb: "Trees, lanterns, benches, and rings.", Icon: Cylinder },
    { id: "screens", blurb: "Displays and panels.", Icon: Settings },
    { id: "people", blurb: "Procedural figures.", Icon: PersonStanding },
    { id: "equipment", blurb: "Tools and gear.", Icon: Crosshair },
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
    useStrictModeDispose(land, (geo) => geo.dispose());
    useStrictModeDispose(road, (geo) => geo.dispose());
    useStrictModeDispose(roadMap, (tex) => tex.dispose());
    const sea = useMemo(() => {
        const waves = createWaveSpectrum({ seed: 1, count: 6, wavelength: 22, amplitude: 0.22, steepness: 0.75 });
        const material = createOceanMaterial(new WaveField({ waves, level: SEA_LEVEL_M }), 0.68);
        material.uniforms.uOrigin.value.set(0, 150);
        return new THREE.Mesh(createOceanGridGeometry(430, 240, 168, 94, 4096), material);
    }, []);
    useStrictModeDispose(sea, mesh => { mesh.geometry.dispose(); mesh.material.dispose(); });
    const angle = useRef(0);
    useFrame(({ camera }, dt) => {
        angle.current += dt * 0.065;
        sea.material.uniforms.uTime.value += dt;
        camera.position.set(44 + Math.cos(angle.current) * 4, 18 + Math.sin(angle.current) * 2, 64);
        camera.lookAt(camera instanceof THREE.PerspectiveCamera && camera.aspect < 1 ? 13 : 25, 8.8, 138);
    });
    return (
        <>
            <Daylight />
            <Wildy />
            <IslandGrove preview />
            <primitive object={sea} />
            <mesh geometry={land} dispose={null}>
                <meshLambertMaterial color="#8da85a" />
            </mesh>
            <mesh geometry={road} dispose={null}>
                <meshBasicMaterial map={roadMap} />
            </mesh>
        </>
    );
}

function Workspace(): React.JSX.Element {
    const [tab, setTab] = useState<Tab>("world");
    const [surface, setSurface] = useState<Surface>(() => projectLink() ? "maker" : new URLSearchParams(location.search).get("tv") === "48" ? "tv" : "menu");
    const [tape] = useState(createBroadcast);
    const busLink = useRef<HTMLAnchorElement>(null);
    useStrictModeDispose(tape, video => { video.pause(); video.removeAttribute("src"); video.load(); });
    const [music] = useState(createSoundtrack);
    const [display, setDisplay] = useState(initialDisplay);
    const [maker, setMaker] = useState(MAKERS[0]!.id);
    const { register, pin, isCurrent, place, clearPlacements, syncVault } = useActions(libraryActions);
    const libraryView = useRef({ ...initialView });
    const [returnTo, setReturnTo] = useState<"library" | "menu" | "playing">("menu");
    const [recipe, setRecipe] = useState<string>();
    const [projectFile, setProjectFile] = useState<string>();
    const [gate, setGate] = useState<LibraryItem | null>(null);
    const [notice, setNotice] = useState("");
    const [character, setCharacter] = useState<KolmoAssetBundle | null>(null);
    const [baseVrmCharacter, setBaseVrmCharacter] = useState<KolmoAssetBundle | null>(null);
    const [ktxConfigured, setKtxConfigured] = useState(false);
    const [libraryError, setLibraryError] = useState("");
    const [r2LoadingKey, setR2LoadingKey] = useState("");
    const [joinCode, setJoinCode] = useState("");
    const roomClient = useRef<KolmoRoomClient | null>(null);
    const joinTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const [joinedClient, setJoinedClient] = useState<KolmoRoomClient | null>(null);
    const connectedRoom = joinedClient?.roomId;

    const leaveRoom = useCallback(() => {
        clearTimeout(joinTimeout.current);
        roomClient.current?.close();
        roomClient.current = null;
        setJoinedClient(null);
    }, []);

    useEffect(() => () => {
        clearTimeout(joinTimeout.current);
        roomClient.current?.close();
    }, []);

    const joinRoom = useCallback(() => {
        const input = joinCode.trim().toLowerCase();
        const roomId = input === "world" ? input : input.startsWith("w1-") ? input : `w1-${input}`;
        if (roomId !== "world" && !/^w1-[a-z0-9]{4,48}$/.test(roomId)) {
            setNotice("Enter world or a crew code of 4 to 48 letters or digits.");
            return;
        }
        leaveRoom();
        setNotice("Connecting to room…");
        try {
            const client = new KolmoRoomClient({ roomId, mode: "coop", world: kolmoWorld });
            roomClient.current = client;
            joinTimeout.current = setTimeout(() => {
                if (roomClient.current !== client) return;
                leaveRoom();
                setNotice("Could not connect to the room. Check the code and try again.");
            }, 15000);
            let joined = false;
            client.subscribe((message) => {
                if (roomClient.current !== client) return;
                if (message.type === "room:snapshot") {
                    clearTimeout(joinTimeout.current);
                    setJoinedClient(client);
                    setNotice(`Connected to ${roomId}.`);
                    if (joined) return;
                    joined = true;
                    clearPlacements();
                    setSession((n) => n + 1);
                    setSurface("playing");
                } else if (message.type === "room:error") {
                    setNotice(message.error);
                }
            });
        } catch (err) {
            leaveRoom();
            setNotice(err instanceof Error ? err.message : String(err));
        }
    }, [joinCode, leaveRoom, clearPlacements]);
    const vault = useMemo(() => createAssetVault(), []);
    const loadIndex = useMemo(() => vaultIndex(vault), [vault]);
    const worldSession = useTrait(kolmoWorld, WorldSessionTrait);
    const context: "foot" | "driving" = worldSession?.mode && worldSession.mode !== "foot" ? "driving" : "foot";
    /** 0 until the first world starts. Each new world gets a new key, so Continue keeps the old one. */
    const [session, setSession] = useState(surface === "tv" ? 1 : 0);
    const run = useMemo(createExpedition, [session]);
    const [inventoryOpen, setInventoryOpen] = useState(false);
    useEffect(() => {
        if (surface !== "playing" && inventoryOpen) setInventoryOpen(false);
    }, [surface, inventoryOpen]);
    useEffect(() => {
        if (surface !== "playing" && surface !== "tv") return;
        function tune(e: KeyboardEvent) {
            if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLInputElement) return;
            if (surface === "playing" && e.code === "Tab") {
                e.preventDefault();
                setInventoryOpen((open) => !open);
                return;
            }
            if (surface === "playing" && inventoryOpen && e.code === "Escape") {
                e.preventDefault();
                setInventoryOpen(false);
                return;
            }
            if (e.code === "KeyY" || (surface === "tv" && e.code === "Escape")) {
                e.preventDefault();
                setSurface(surface === "tv" ? "playing" : "tv");
            }
        }
        window.addEventListener("keydown", tune);
        return () => window.removeEventListener("keydown", tune);
    }, [surface, inventoryOpen]);
    const [showAssets,setShowAssets] = useState(()=>new URLSearchParams(location.hash.slice(1)).has("assets"));
    function openRecipe(key: string, resume = false) {
        const stock = recipes.find(r => r.key === key);
        if (!stock) return;
        linkProject(resume ? sessionStorage.getItem("workshop/edited/" + key) ?? "" : "");
        setReturnTo(surface === "playing" ? "playing" : "library");
        setProjectFile(undefined);
        setRecipe(key);
        setMaker(stock.domain);
        setShowAssets(false);
        setSurface("maker");
    }

    function projectAssets(id?: string) {
        setReturnTo(surface === "library" ? "library" : "menu");
        setProjectFile(id);
        setRecipe(undefined);
        const token = projectLink() || sessionStorage.getItem("workshop/current") || "";
        if (token) linkProject(token,true);
        setMaker("garage");
        setShowAssets(true);
        setSurface("maker");
    }

    const rendererReady = useCallback(() => setKtxConfigured(true), []);

    useEffect(() => {
        const menuOpen = surface !== "playing" || inventoryOpen;
        document.documentElement.dataset.kolmoMenuOpen = menuOpen ? "true" : "false";
        window.dispatchEvent(new Event("kolmo:menu-state"));
        if (menuOpen && document.pointerLockElement) document.exitPointerLock();
        return () => {
            document.documentElement.dataset.kolmoMenuOpen = "false";
            window.dispatchEvent(new Event("kolmo:menu-state"));
        };
    }, [surface, inventoryOpen]);

    const [avatar, setAvatar] = useState<AssetLease | null>(null);
    useStrictModeDispose(avatar, asset => asset.release());
    const [test, setTest] = useState<{bytes: Uint8Array; bundle: KolmoAssetBundle; lease?: AssetLease} | null>(null);
    useStrictModeDispose(test, t => {
        if (t.lease) t.lease.release();
        else disposeKhrBundle(t.bundle);
    });

    const playVehicle = useCallback(async (bytes:Uint8Array) => {
        const {bundle,kind} = await admitGameAsset(bytes);
        if (kind !== "vehicle") {
            disposeKhrBundle(bundle);
            throw Error("No vehicle rig in this model");
        }
        leaveRoom();
        setTest({bundle,bytes});
        setSession(n=>n+1);
        setSurface("playing");
    },[leaveRoom]);
    const spawnLibraryItem = useCallback((item: LibraryItem) => {
        if (!item.bundle || !isCurrent(item)) return;
        if (item.kind === "vehicle") {
            const lease = pin(item);
            if (!lease) return;
            leaveRoom();
            setTest({ bundle: lease.bundle, bytes: lease.copyBytes(), lease });
            setSession(n => n + 1);
            setSurface("playing");
            return;
        }
        if (item.kind === "character") {
            const lease = pin(item);
            if (!lease) return;
            setAvatar(lease);
            setBaseVrmCharacter(item.bundle);
            setCharacter(item.bundle);
            setSession((n) => n || 1);
            setSurface("playing");
            return;
        }
        if (!place(item, (idx) => {
            // Keep the first row in view of the starting first-person camera.
            const column = [0, 1, -1, 2, -2][idx % 5];
            return surfaceAt(8.4 + column * 1.25, 11 + 1.5 * Math.floor(idx / 5), 1.1);
        })) return;
        setSession((n) => n || 1);
        setSurface("playing");
    }, [isCurrent, place, pin, leaveRoom]);

    async function playAsset(file: ProjectAsset, fetch: () => Promise<Uint8Array>) {
        const item = await register({ project: file, fetch });
        leaveRoom();
        setShowAssets(true);
        spawnLibraryItem(item);
    }

    useEffect(() => {
        const params = new URLSearchParams(location.search);
        if (params.get("cadTest") !== "1") return;
        const raw = sessionStorage.getItem("kolmo:cadTestGlb");
        sessionStorage.removeItem("kolmo:cadTestGlb");
        params.delete("cadTest");
        const nextUrl = `${location.pathname}${params.toString() ? `?${params.toString()}` : ""}${location.hash}`;
        history.replaceState(history.state, "", nextUrl);
        if (!raw) return;
        let cancel = false;
        void (async () => {
            try {
                const parsed = JSON.parse(raw) as { name?: string; base64?: string };
                if (!parsed.base64) return;
                const bin = atob(parsed.base64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                const item = await register({
                    localName: parsed.name || "cad_asset.glb",
                    gate: () => admitGameAsset(bytes),
                });
                if (!cancel) spawnLibraryItem(item);
            } catch (err) {
                if (!cancel) setNotice(err instanceof Error ? err.message : String(err));
            }
        })();
        return () => {
            cancel = true;
        };
    }, [register, spawnLibraryItem]);

    useEffect(() => {
        if (character || !ktxConfigured) return;
        let cancel = false;
        void (async () => {
            try {
                const loadStarterUrl = starterGlbModules["../../crash-test-dummy.glb"] ?? starterGlbModules["../crash-test-dummy.glb"];
                if (!loadStarterUrl) return;
                const res = await fetch(await loadStarterUrl() as string);
                if (!res.ok) return;
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (cancel) return;
                const item = await register({ starter: true, gate: () => admitGameAsset(bytes) });
                if (cancel || item.kind !== "character") return;
                const lease = pin(item);
                if (!lease) return;
                setAvatar(lease);
                setBaseVrmCharacter(item.bundle);
                setCharacter(fitWardrobeToPersonBundle(item.bundle, [
                    {preset:"tank",slot:"top",colorHex:"#358b87",widthMul:.84,offset:[0,-.018,0]},
                    {preset:"cargo-pants",slot:"bottom",colorHex:"#344351",widthMul:.81},
                ], {maskOccludedBody:false}));

            } catch (err) {
                if (!cancel) setNotice(err instanceof Error ? err.message : String(err));
            }
        })();
        return () => {
            cancel = true;
        };
    }, [register, pin, character, ktxConfigured]);

    useEffect(() => {
        if (!vault || (surface !== "library" && !inventoryOpen)) return;
        let cancel = false;
        setLibraryError("");
        void loadIndex()
            .then(({ entries, warning }) => {
                if (cancel) return;
                syncVault(entries);
                if (warning) setLibraryError(warning);
            })
            .catch((err) => {
                if (!cancel) setLibraryError(String(err));
            });
        return () => {
            cancel = true;
        };
    }, [loadIndex, surface, inventoryOpen, syncVault]);

    const loadR2Asset = useCallback(async (entry: VaultAssetEntry) => {
        if (!vault) return;
        setLibraryError("");
        setR2LoadingKey(entry.key);
        try {
            const item = await register({
                vault: entry,
                gate: async () => admitGameAsset(new Uint8Array(await vaultBytes(vault, entry))),
            });
            setGate(item);
            setSurface("gate");
        } catch (err) {
            setLibraryError(err instanceof Error ? err.message : String(err));
        } finally {
            setR2LoadingKey("");
        }
    }, [register, vault]);


    return (
        <div className="kolmo-root">
            <Soundtrack music={music} run={run} playing={surface === "playing"} />
            {session > 0 ? (
                <div className="kolmo-canvas-stage" style={surface === "playing" && !inventoryOpen ? undefined : { pointerEvents: "none" }}>
                    <Game shadows
                        key={session}
                        touchControls={false}
                        onRendererReady={rendererReady}
                        paused={surface !== "playing"}
                        overlay={
                            surface === "playing" ? (
                                <>
                                    <MobileHud
                                        context={context}
                                        onOpenMenu={() => {
                                            if (test) {
                                                setTest(null);
                                                setSession(0);
                                                setSurface("maker");
                                            } else setSurface("menu");
                                        }}
                                    />
                                    {!inventoryOpen && <TrailHud run={run} />}
                                    <WorldHotbar
                                        inventoryOpen={inventoryOpen}
                                        onToggleInventory={() => setInventoryOpen((o) => !o)}
                                        driving={context === "driving"}
                                    />
                                    {inventoryOpen ? (
                                        <WorldInventory
                                            onClose={() => setInventoryOpen(false)}
                                            vault={vault}
                                            onEditInWorkshop={openRecipe}
                                            onSelectVaultEntry={(entry) => {
                                                setInventoryOpen(false);
                                                void loadR2Asset(entry);
                                            }}
                                        />
                                    ) : null}
                                </>
                            ) : null
                        }
                    >
                        {surface !== "tv" && <WorldDisplay mode={display} />}
                        <MangosteenTV link={busLink} tape={tape} watching={surface === "tv"} playing={surface === "playing"} />
                        <PlayWorld run={run} test={test} character={character} roomClient={joinedClient} />
                    </Game>
                </div>
            ) : (
                <div className="kolmo-canvas-stage">
                    <Canvas renderer={{ shadows: true, toneMapping: THREE.NoToneMapping, logarithmicDepthBuffer: true }} frameloop={surface === "menu" ? "always" : "demand"}
                        camera={{ fov: 48, near: 0.1, far: 2000, position: [0, 42, 80] }}
                        onCreated={({ renderer }) => {
                            configureSharedKtx2Renderer(renderer);
                            rendererReady();
                        }}
                    >

                        <WorldDisplay mode={display} />
                        <MenuLand />
                    </Canvas>
                </div>
            )}

            {surface === "tv" && <BusStop link={busLink} />}
            {surface === "tv" && <TVRemote tape={tape} leave={() => setSurface("playing")} />}
            {surface === "menu" ? (
                <div className="kolmo-menu-shell">
                    <section className={tab === "workshop" ? "kolmo-nav-sheet is-workshop" : "kolmo-nav-sheet"}>
                        <header className="kolmo-brand-overlay">
                            <div className="kolmo-world-tag"><i /> KOLMO</div>
                            <h1 className="kolmo-logo">WILDY</h1>
                            {tab === "world" && <p>Build a home on Kolmo Island. Cross the bridge and see how far you can drive.</p>}
                        </header>
                        <div className="kolmo-mode-pills" role="tablist">
                            <button type="button" role="tab" aria-selected={tab === "world"} className={tab === "world" ? "kolmo-pill is-active" : "kolmo-pill"} onClick={() => setTab("world")}>World</button>
                            <button type="button" role="tab" aria-selected={tab === "workshop"} className={tab === "workshop" ? "kolmo-pill is-active" : "kolmo-pill"} onClick={() => setTab("workshop")}>Workshop</button>
                        </div>
                        {tab === "world" ? (
                            <nav className="kolmo-world-actions">
                                <button type="button" className="kolmo-primary-row" onClick={() => { setSession((n) => n || 1); setSurface("playing"); }}>
                                    <span className="kolmo-row-label"><Play {...MARK} size={18} fill="currentColor" /> Continue</span>
                                    <ChevronRight {...MARK} size={18} />
                                </button>
                                <button type="button" className="kolmo-menu-row" onClick={() => { leaveRoom(); clearPlacements(); setSession((n) => n + 1); setSurface("playing"); }}>
                                    <Plus {...MARK} size={18} /> New world
                                </button>
                                <button type="button" className="kolmo-menu-row" onClick={() => setSurface("library")}>
                                    <Library {...MARK} size={18} /> Library
                                </button>
                                <a className="kolmo-menu-row" href="/cad">
                                    <Cylinder {...MARK} size={18} /> CAD Studio
                                </a>
                                <button type="button" className="kolmo-menu-row" onClick={() => { setSession(n => n || 1); setSurface("tv"); }}>
                                    <Tv {...MARK} size={18} /> Mangosteen TV · CH 48
                                </button>
                                <label className="kolmo-menu-row kolmo-display">
                                    <Settings {...MARK} size={18} /> Display
                                    <select aria-label="Display" value={display} onChange={e => {
                                        const mode = e.target.value as RasterMode;
                                        setDisplay(mode);
                                        try { localStorage.setItem("kolmo.display", mode); } catch { /* session only */ }
                                    }}>
                                        {Object.entries(displays).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                                    </select>
                                </label>
                                <AudioSettings music={music} />
                                <form className="kolmo-inline-drawer" onSubmit={(event) => { event.preventDefault(); joinRoom(); }}>
                                    <input value={joinCode} placeholder="Room code" aria-label="Room code" onChange={(event) => setJoinCode(event.target.value)} />
                                    <button type="submit"><Users {...MARK} size={16} /> Join</button>
                                </form>
                                {connectedRoom ? <button type="button" className="kolmo-menu-row" onClick={leaveRoom}>Leave {connectedRoom}</button> : null}
                                {notice ? <p className="kolmo-note">{notice}</p> : null}
                            </nav>
                        ) : (
                            <div className="kolmo-workshop-panel">
                                <div className="kolmo-card-grid">
                                    <button type="button" className="kolmo-workshop-card" onClick={() => projectAssets()}>
                                        <span className="kolmo-card-mark"><FolderUp {...MARK} /></span>
                                        <strong>Project assets</strong>
                                        <small>Upload files or folders</small>
                                    </button>
                                    <button type="button" className="kolmo-workshop-card" onClick={() => setSurface("library")}>
                                        <span className="kolmo-card-mark"><Library {...MARK} /></span>
                                        <strong>Library</strong>
                                        <small>Browse models and recipes</small>
                                    </button>
                                    <a className="kolmo-workshop-card" href="/cad">
                                        <span className="kolmo-card-mark"><Cylinder {...MARK} /></span>
                                        <strong>CAD Studio</strong>
                                        <small>Schema CAD, YAML &amp; HF Vault</small>
                                    </a>
                                    {MAKERS.map((item) => (
                                        <button key={item.id} type="button" className="kolmo-workshop-card" onClick={() => { linkProject(""); setReturnTo("menu"); setRecipe(undefined); setProjectFile(undefined); setShowAssets(false); setMaker(item.id); setSurface("maker"); }}>
                                            <span className="kolmo-card-mark"><item.Icon {...MARK} /></span>
                                            <strong>{domainName(item.id)}</strong>
                                            <small>{item.blurb}</small>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                    </section>
                    <div className="kolmo-route-stamp"><Route size={20} /> ROUTE 01 <i /> NARROWS BRIDGE</div>
                </div>
            ) : null}

            {surface === "gate" && gate ? (
                <div className="kolmo-modal-overlay">
                    <div className="kolmo-gate-dialog">
                        <header className="kolmo-dialog-header">
                            <h2>{assetName(gate.name)}</h2>
                            <button type="button" onClick={() => setSurface("library")}>Close</button>
                        </header>
                        <p className={gate.valid ? "kolmo-gate-ok" : "kolmo-gate-bad"}>
                            {gate.valid ? "Admitted to this session’s Library." : "This model has problems to fix before it can be saved."}
                        </p>
                        <p className="kolmo-note">{(gate.bytes / 1024).toFixed(1)} KB</p>
                        {gate.issues.length > 0 ? <ul>{gate.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul> : null}
                        <footer className="kolmo-dialog-footer">
                            <button type="button" disabled={!gate.valid} onClick={() => setSurface("library")}>Open library</button>
                            {gate.valid && gate.bundle ? (
                                <button type="button" onClick={() => spawnLibraryItem(gate)}>
                                    {gate.kind === "character" ? "Play character" : "Spawn in world"}
                                </button>
                            ) : null}
                        </footer>
                    </div>
                </div>
            ) : null}

            {surface === "library" ? (
                <AssetLibrary
                    error={libraryError}
                    loadingKey={r2LoadingKey}
                    vault={vault}
                    makers={MAKERS}
                    view={libraryView}
                    origin={tab === "world" ? "World" : "Workshop"}
                    onImportFile={() => projectAssets()}
                    onAction={(entry, resume) => {
                        if ("item" in entry) spawnLibraryItem(entry.item);
                        else if (entry.source === "Workshop") openRecipe(entry.key, resume);
                        else if (entry.source === "Project") projectAssets(entry.file.id);
                        else void loadR2Asset(entry.file);
                    }}
                    onClose={() => setSurface("menu")}
                />
            ) : null}

            {surface === "maker" && maker === "character" ? (
                <CharacterMaker
                    baseVrmBundle={baseVrmCharacter}
                    onClose={() => setSurface("menu")}
                    onApplyAndPlay={(nextBundle) => {
                        setCharacter(nextBundle);
                        setSession((n) => n || 1);
                        setSurface("playing");
                    }}
                />
            ) : surface === "maker" ? (
                <Suspense fallback={<div className="kolmo-modal-overlay">Loading Workshop…</div>}>
                    <WorkshopStation showAssets={showAssets} initialKey={recipe} initialFile={projectFile}
                      returnLabel={returnTo === "library" ? "Library" : returnTo === "playing" ? "Inventory" : "Workshop"}
                      onAssetPlay={playAsset} schema={WORKSTATIONS[maker]!} onClose={()=>{
                          linkProject("");
                          setProjectFile(undefined);
                          setRecipe(undefined);
                          setSurface(returnTo);
                          if (returnTo === "playing") setInventoryOpen(true);
                      }}
                      onDrive={async (bytes,doc)=>{
                        setShowAssets(false);
                        await playVehicle(bytes);
                        setMaker(recipes.find(entry => entry.key === doc.key)?.domain ?? maker);

                      }}/>
                </Suspense>
            ) : null}
        </div>
    );
}

const mountNode = document.getElementById("root");
if (!mountNode) throw new Error("Missing #root");
createRoot(mountNode).render(
    <WorldProvider world={kolmoWorld}>
        <Workspace />
    </WorldProvider>,
);
