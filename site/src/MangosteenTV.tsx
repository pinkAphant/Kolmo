import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { CuboidCollider, RigidBody } from "@pinkaphant/react-three-rapier";
import { disposeKhrBundle } from "@khr3/core/bundle";
import * as THREE from "three";
import { compileScreenBundle, readScreenSocketSizeM } from "../../src/screens/index.ts";
import { useStrictModeDispose } from "../../src/playContext.ts";
import { surfaceAt } from "./island.ts";

const stand = surfaceAt(-4.8, 18);
const top = 1.17;
type BusLink = React.RefObject<HTMLAnchorElement | null>;

// Only offer the crossing on the local installation, where Pile runs on
// its own Vite port. No requests leave the island until the viewer clicks.
export function BusStop({ link }: { link: BusLink }) {
    if (!["127.0.0.1", "localhost"].includes(location.hostname)) return null;
    return <a ref={link} hidden className="kolmo-bus-stop" href="http://127.0.0.1:8000/?pair=route106">
        <span>Ride to Pile ↗</span>
    </a>;
}

export function createBroadcast() {
    const tape = document.createElement("video");
    tape.loop = tape.playsInline = tape.muted = true;
    tape.preload = "none";
    tape.src = "/traffic.mp4";
    return tape;
}

// Match the bus leaving the right edge of the printed captions. It rounds
// the grille, falls onto the shelf, then parks under the input jacks.
function LastBus({ tape, bus }: { tape: HTMLVideoElement; bus: React.RefObject<THREE.Group | null> }) {
    useFrame(() => {
        const b = bus.current;
        if (!b) return;
        const t = tape.currentTime - 74.6;
        b.visible = t >= 0;
        if (!b.visible) return;
        const turn = Math.min(1, t / 1.8);
        const drop = Math.min(1, Math.max(0, (t - 1.5) / 0.34));
        const road = Math.min(1, Math.max(0, (t - 1.84) / 6));
        const angle = (1 - turn) * Math.PI;
        const bounce = t > 1.84 ? 0.018 * Math.abs(Math.sin(19 * (t - 1.84))) * Math.exp(-6 * (t - 1.84)) : 0;
        b.rotation.y = -angle;
        b.position.set(0.273 + 0.056 * Math.sin(angle) - 0.45 * road,
            0.232 - 0.217 * drop ** 2 + bounce, 0.286 + 0.056 * Math.cos(angle));
    });
    return (
        <group ref={bus} visible={false} name="Last bus out of Pile">
            <mesh><boxGeometry args={[0.062, 0.025, 0.023]} /><meshStandardMaterial color="#ffac22" /></mesh>
            <mesh position={[0, 0.003, 0]}><boxGeometry args={[0.058, 0.011, 0.024]} /><meshStandardMaterial color="#282542" /></mesh>
            {[-2, -1, 0, 1, 2].map(n => <mesh key={n} position={[n * 0.011, 0.003, 0]}>
                <boxGeometry args={[0.002, 0.013, 0.025]} /><meshStandardMaterial color="#ffbe32" />
            </mesh>)}
            {[-0.02, 0.02].map(x => <mesh key={x} position={[x, -0.01, 0]} rotation={[Math.PI / 2, 0, 0]}>
                <cylinderGeometry args={[0.005, 0.005, 0.026, 12]} /><meshStandardMaterial color="#130e21" />
            </mesh>)}
        </group>
    );
}

// A separate camera leaves the driver's view intact on return to the island.
function WatchCamera({ glass, tape, bus, link }: {
    glass: React.RefObject<THREE.Mesh | null>; tape: HTMLVideoElement;
    bus: React.RefObject<THREE.Group | null>; link: BusLink;
}) {
    const point = useMemo(() => new THREE.Vector3(), []);
    const camera = useMemo(() => new THREE.PerspectiveCamera(45, 1, 0.01, 1000), []);
    useFrame(({ renderer, scene, size }) => {
        if (!glass.current) return;
        const aspect = size.width / size.height;
        if (camera.aspect !== aspect) {
            camera.aspect = aspect;
            camera.updateProjectionMatrix();
        }
        glass.current.getWorldPosition(camera.position);
        // Pull back as the bus leaves the picture. Keep the shelf above the controls.
        const reveal = THREE.MathUtils.smoothstep(tape.currentTime, 72, 75);
        camera.position.y -= 0.034 + 0.045 * reveal;
        camera.position.z += Math.max(0.37 / aspect, 0.336 + reveal * 0.045) / Math.tan(Math.PI / 8);
        renderer.render(scene, camera);
        // The island uses a second camera. Project the actual model into a
        // keyboard-accessible link instead of raycasting with the pilot camera.
        const target = link.current;
        if (target && bus.current) {
            const landed = tape.currentTime >= 76.44;
            if (target.hidden === landed) target.hidden = !landed;
            if (landed) {
                bus.current.getWorldPosition(point).project(camera);
                target.style.left = (1 + point.x) * size.width / 2 + "px";
                target.style.top = (1 - point.y) * size.height / 2 + "px";
                target.style.width = Math.max(48, Math.min(size.width, size.height) * 0.13) + "px";
            }
        }
    }, { phase: "render" });
    return null;
}

export function MangosteenTV({ tape, watching, playing, link }: {
    tape: HTMLVideoElement; watching: boolean; playing: boolean; link: BusLink;
}) {
    const crt = useMemo(() => compileScreenBundle("crt-tv", { bodyColor: 0x714484, bezelColor: 0x261932 }), []);
    useStrictModeDispose(crt, b => disposeKhrBundle(b, { disposeTemplate: true }));
    const socket = crt.socketPoses.Socket_Screen!;
    const [width, height] = readScreenSocketSizeM(crt.scene, "Socket_Screen")!;
    const glass = useRef<THREE.Mesh>(null);
    const bus = useRef<THREE.Group>(null);
    const texture = useMemo(() => {
        const map = new THREE.VideoTexture(tape);
        map.colorSpace = THREE.SRGBColorSpace;
        return map;
    }, [tape]);
    useStrictModeDispose(texture, map => map.dispose());
    useEffect(() => {
        if (watching) void tape.play().catch(() => {});
        if (!watching && !playing) tape.pause();
    }, [watching, playing, tape]);
    return (
        <RigidBody type="fixed" colliders={false} position={stand}>
            <CuboidCollider args={[0.49, top / 2, 0.42]} position={[0, top / 2, 0]} />
            <CuboidCollider args={[0.34, 0.28, 0.26]} position={[0, top + 0.28, -0.03]} />
            <mesh position={[0, top - 0.033, 0]}><boxGeometry args={[0.98, 0.066, 0.84]} /><meshStandardMaterial color="#a06940" /></mesh>
            <mesh position={[0, top / 2 - 0.066, 0]}><boxGeometry args={[0.84, top, 0.72]} /><meshStandardMaterial color="#345453" /></mesh>
            <group position={[0, top, 0]}>
                <primitive object={crt.scene} />
                <group position={socket.position} quaternion={socket.quaternion}>
                    <mesh ref={glass} position={[0, 0, 0.0015]}>
                        <planeGeometry args={[width, height]} />
                        <meshBasicMaterial map={texture} toneMapped={false} />
                    </mesh>
                </group>
                <LastBus tape={tape} bus={bus} />
                {watching && <WatchCamera glass={glass} tape={tape} link={link} bus={bus} />}
            </group>
        </RigidBody>
    );
}

export function TVRemote({ tape, leave }: { tape: HTMLVideoElement; leave: () => void }) {
    const [paused, setPaused] = useState(tape.paused);
    const [error, setError] = useState(!!tape.error);
    useEffect(() => {
        const sync = () => { setPaused(tape.paused); setError(!!tape.error); };
        const events = ["pause", "play", "error"];
        events.forEach(event => tape.addEventListener(event, sync));
        sync();
        return () => events.forEach(event => tape.removeEventListener(event, sync));
    }, [tape]);
    return <div className="kolmo-remote" role="group" aria-label="Mangosteen TV">
        <strong>CH 48</strong>
        {error ? <span>Signal lost</span> : <button onClick={() => paused ? void tape.play() : tape.pause()}>{paused ? "Play" : "Pause"}</button>}
        <button onClick={() => { tape.currentTime = 0; void tape.play(); }}>Replay</button>
        <button onClick={leave}>Back to island</button>
    </div>;
}
