import { sandstone } from "./sandstone.ts";
import { memo, useContext, useMemo, useRef } from "react";
import * as T from "three";
import { Fn, dot, float, max, mix, normalize, positionLocal, pow, smoothstep, vec3 } from "three/tsl";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { CuboidCollider, RigidBody, TrimeshCollider } from "@pinkaphant/react-three-rapier";
import { height, type Heightfield } from "@khr3/world";
import { PlayContext, useStrictModeDispose } from "../../src/playContext.ts";
import { BRIDGE_START, BRIDGE_X, DECK_Y, TILE, WILDY_START, highwayX, highwayY, randomStream, stopFor } from "../../src/net/route.ts";
import { cabins, forest } from "./landmarks.ts";
import { roadX, surfaceAt } from "./island.ts";
import type { Point } from "./wildy.ts";

type Shape = "box" | "rock" | "pine" | "post";
function geometry(shape: Shape) {
    switch (shape) {
        case "box": return new T.BoxGeometry();
        case "pine": return new T.ConeGeometry(1, 1, 8);
        case "rock": return new T.DodecahedronGeometry(1);
        case "post": return new T.CylinderGeometry(0.5, 0.5, 1, 8);
    }
}

/** One draw per primitive per chunk, including cable stays, tree crowns and grass. */
class Batch {
    shapes = new Map<Shape, { matrix: T.Matrix4; color: T.Color }[]>();
    add(shape: Shape, color: string, pos: Point, size: Point, rotation: Point = [0, 0, 0]) {
        const items = this.shapes.get(shape) ?? [];
        items.push({ color: new T.Color(color), matrix: new T.Matrix4().makeRotationFromEuler(new T.Euler(...rotation))
            .scale(new T.Vector3(...size)).setPosition(...pos) });
        this.shapes.set(shape, items);
    }
    beam(color: string, a: Point, b: Point, width: number) {
        const p = new T.Vector3(...a), q = new T.Vector3(...b);
        const axis = q.clone().sub(p);
        const rot = new T.Euler().setFromQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), axis.clone().normalize()));
        this.add("box", color, p.lerp(q, 0.5).toArray(), [width, axis.length(), width], [rot.x, rot.y, rot.z]);
    }
    finish() {
        const group = new T.Group();
        for (const [shape, items] of this.shapes) {
            const mat = new T.MeshStandardMaterial({ flatShading: true, roughness: 0.94 });
            const mesh = new T.InstancedMesh(geometry(shape), mat, items.length);
            items.forEach(({ matrix, color }, i) => {
                mesh.setMatrixAt(i, matrix);
                mesh.setColorAt(i, color);
            });
            mesh.name = shape;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.raycast = () => {};
            group.add(mesh);
        }
        return group;
    }
}

function useBatch(group: T.Group) {
    useStrictModeDispose(group, g => {
        for (const child of g.children) {
            const mesh = child as T.InstancedMesh<T.BufferGeometry, T.Material>;
            mesh.geometry.dispose();
            mesh.material.dispose();
            mesh.dispose();
        }
    });
    return group;
}

export function Sign({ title, sub, at, yaw = Math.PI, width = 3.2 }: {
    title: string; sub: string; at: Point; yaw?: number; width?: number;
}) {
    const map = useMemo(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 512;
        canvas.height = 200;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#143e40";
        ctx.fillRect(0, 0, 512, 200);
        ctx.strokeStyle = "#f9e9be";
        ctx.lineWidth = 6;
        ctx.strokeRect(9, 9, 494, 182);
        ctx.textAlign = "center";
        ctx.fillStyle = "#fff5d7";
        ctx.font = "900 78px sans-serif";
        ctx.fillText(title.toUpperCase(), 256, 100, 455);
        ctx.fillStyle = "#ffc459";
        ctx.font = "bold 43px monospace";
        ctx.fillText(sub.toUpperCase(), 256, 159, 450);
        const texture = new T.CanvasTexture(canvas);
        texture.colorSpace = T.SRGBColorSpace;
        return texture;
    }, [title, sub]);
    useStrictModeDispose(map, t => t.dispose());
    return <group position={at} rotation-y={yaw}>
        <mesh><boxGeometry args={[width, width * 0.39, 0.09]} /><meshStandardMaterial color="#34413e" /></mesh>
        <mesh position-z={0.05}><planeGeometry args={[width, width * 0.39]} /><meshBasicMaterial map={map} /></mesh>
    </group>;
}

const span = WILDY_START - BRIDGE_START;
function buildBridge() {
    const b = new Batch();
    const steel = "#c74926", lit = "#f17136", dark = "#722e26", pale = "#eddfbd";
    b.add("box", "#534b45", [0, -0.38, span / 2], [8.6, 0.68, span]);
    for (const s of [-1, 1]) {
        const x = s * 4;
        b.add("box", steel, [x, -0.4, span / 2], [0.66, 1.2, span]);
        b.add("box", pale, [s * 3.74, 0.87, span / 2], [0.16, 0.17, span]);
        b.add("box", dark, [s * 3.74, 0.47, span / 2], [0.12, 0.12, span]);
        for (let k = 0; k <= span; k += 2) {
            b.add("box", steel, [s * 3.74, 0.49, k], [0.16, 1.04, 0.16]);
            if (k % 8 === 0) b.add("box", "#ffbd47", [s * 3.74, 1.07, k], [0.21, 0.13, 0.21]);
        }
        const cable = (z: number) => z < 24 ? 1 + z * 0.8 : z > 88 ? 1 + (112 - z) * 0.8 : 4.2 + (z - 56) ** 2 / 64;
        for (let k = 0; k < span; k += 4) {
            b.beam(steel, [x, cable(k), k], [x, cable(k + 4), k + 4], 0.32);
            b.add("box", dark, [x, cable(k) / 2, k], [0.09, cable(k), 0.09]);
        }
        for (const z of [24, 88]) {
            b.add("box", "#76695a", [x, -4, z], [2.9, 6.8, 4.2]);
            b.add("box", steel, [s * 4.45, 9.85, z], [1.36, 22, 1.9]);
            b.add("box", lit, [s * 4.45, 10, z - 0.97], [0.72, 21.4, 0.1]);
            b.add("box", dark, [s * 4.45, 20.9, z], [1.59, 0.56, 2.16]);
            b.add("box", pale, [s * 4.45, 21.34, z], [0.63, 0.42, 0.63]);
            for (const h of [9, 14]) b.beam(steel, [x, h, z], [-x, h + 5, z], 0.48);
        }
    }
    for (const z of [24, 88]) {
        for (const h of [8.6, 14, 19.5]) b.add("box", steel, [0, h, z], [9, 0.94, 1.62]);
        b.add("box", "#675749", [0, -1.53, z], [11.3, 1, 3.5]);
    }
    return b;
}

export const Bridge = memo(function Bridge({ preview = false }: { preview?: boolean }) {
    const bridge = useBatch(useMemo(() => buildBridge().finish(), []));
    const faces = useMemo(() => preview ? null : instanceFaces(bridge, "box"), [bridge, preview]);
    return <group position={[BRIDGE_X, DECK_Y, BRIDGE_START]} name="Narrows Bridge">
        <primitive object={bridge} />
        <Sign at={[0, 7.22, 23.8]} title="Wildy ↑" sub="Route 01" width={5} />
        <Sign at={[0, 7.22, 88.2]} title="Home ↑" sub="Kolmo Island" width={5} yaw={0} />
        {!preview && <RigidBody type="fixed" colliders={false}>
            {faces && <TrimeshCollider args={[faces.points, faces.triangles]} />}
        </RigidBody>}
    </group>;
});

function buildForest() {
    const b = new Batch(), r = randomStream(91, 81);
    for (const { at: [x, y, z], kind, scale: s } of forest) {
        if (kind === "Boulder") {
            b.add("rock", r() < 0.5 ? "#85877b" : "#b6a68b", [x, y + 0.36 * s, z], [1.16 * s, s, 0.97 * s], [r(), r(), r()]);
            continue;
        }
        b.add("post", "#674131", [x, y + 1.6 * s, z], [0.45 * s, 4 * s, 0.45 * s]);
        const colors = r() < 0.5 ? ["#194c3b", "#27634b", "#498154"] : ["#355b38", "#4d753f", "#719651"];
        colors.forEach((color, n) => {
            const a = (1.74 - n * 0.29) * s;
            b.add("pine", color, [x, y + (2.65 + 1.17 * n) * s, z], [a, s * 3.35, a], [0, r(), 0]);
        });
    }
    for (let k = 0; k < 4200; k++) {
        const x = r() * 196 - 98, z = r() * 184 - 86;
        if (Math.abs(x - roadX(z)) < 4.3 || cabins.some(([a,,c]) => Math.hypot(x - a, z - c) < 5)) continue;
        const p = surfaceAt(x, z, 0.06);
        b.add("pine", r() < 0.4 ? "#a8b94f" : "#658842", p, [0.15, 0.18 + r() * 0.36, 0.13], [0, 0, r() - 0.5]);
    }
    for (const z of [18, 76]) {
        const [x, y] = surfaceAt(roadX(z) - 5.6, z);
        b.add("post", "#564d3d", [x, y + 1.17, z + 0.11], [0.15, 2.65, 0.15]);
    }
    return b;
}

export const IslandGrove = memo(function IslandGrove({ preview = false }: { preview?: boolean }) {
    const group = useBatch(useMemo(() => buildForest().finish(), []));
    return <>
        <primitive object={group} />
        {[18, 76].map(z => <Sign key={z} at={surfaceAt(roadX(z) - 5.6, z, 2.5)} title="Wildy ↑" sub={z === 18 ? "Cabins →" : "Narrows Br."} />)}
        {!preview && <RigidBody type="fixed" colliders={false}>
            {forest.map(({ kind, at: [x, y, z], scale: s }, i) => kind === "Pine"
                ? <CuboidCollider key={i} position={[x, y + 1.3 * s, z]} args={[0.18 * s, 1.85 * s, 0.18 * s]} />
                : <CuboidCollider key={i} position={[x, y + 0.42 * s, z]} args={[0.78 * s, 0.65 * s, 0.72 * s]} />)}
        </RigidBody>}
    </>;
});

function desert(field: Heightfield, i: number, j: number) {
    const r = randomStream(i, j), b = new Batch();
    for (let k = 0; k < 310; k++) {
        const x = field.originX + r() * TILE, z = field.originZ + r() * TILE;
        const d = Math.abs(x - highwayX(z));
        if (d < 24 || z < WILDY_START + 19) continue;
        const y = height(field, x, z);
        const s = 0.5 + r() * 1.5;
        if (r() < 0.26) {
            b.add("post", "#477151", [x, y + s, z], [0.28 * s, 2.3 * s, 0.28 * s]);
            b.add("post", "#5c8050", [x + 0.42 * s, y + 1.22 * s, z], [0.22 * s, s, 0.22 * s]);
            b.add("box", "#477151", [x + 0.21 * s, y + 0.83 * s, z], [0.45 * s, 0.2 * s, 0.21 * s]);
        } else {
            b.add("rock", k % 3 === 0 ? "#929041" : "#b87344", [x, y + 0.11 * s, z], [s, 0.63 * s, 0.88 * s], [r(), r(), 0]);
        }
    }
    if (i === 0) {
        for (let z = field.originZ; z < field.originZ + TILE; z += 32) {
            const p = (a: number): Point => [highwayX(a) - 8, highwayY(a) + 6.1, a];
            const [x, y] = p(z);
            b.add("post", "#69412d", [x, y - 3, z], [0.22, 6.65, 0.22]);
            b.add("box", "#624433", [x, y - 0.17, z], [2.12, 0.16, 0.16]);
            const [nx, ny] = p(z + 32);
            for (const side of [-0.82, 0.82]) {
                const mid: Point = [(x + nx) / 2 + side, (y + ny) / 2 - 0.82, z + 16];
                b.beam("#382f29", [x + side, y, z], mid, 0.048);
                b.beam("#382f29", mid, [nx + side, ny, z + 32], 0.048);
            }
        }
        const stop = stopFor(j);
        b.add("post", "#67513f", [stop.x + 6, stop.y + 1.3, stop.z - 13.89], [0.14, 2.85, 0.14]);
    }
    return b;
}

/** Use the actual instanced triangles for the static collision surface. */
function instanceFaces(group: T.Group, name: Shape) {
    const mesh = group.getObjectByName(name) as T.InstancedMesh | undefined;
    if (!mesh) return null;
    const source = mesh.geometry.attributes.position!, index = mesh.geometry.index!;
    const points = new Float32Array(mesh.count * source.count * 3);
    const triangles = new Uint32Array(mesh.count * index.count);
    const matrix = new T.Matrix4(), v = new T.Vector3();
    for (let n = 0; n < mesh.count; n++) {
        mesh.getMatrixAt(n, matrix);
        for (let k = 0; k < source.count; k++)
            v.fromBufferAttribute(source, k).applyMatrix4(matrix).toArray(points, (n * source.count + k) * 3);
        for (let k = 0; k < index.count; k++)
            triangles[n * index.count + k] = index.getX(k) + n * source.count;
    }
    return { points, triangles };
}

function Roadside({ field, i, j }: { field: Heightfield; i: number; j: number }) {
    const group = useBatch(useMemo(() => desert(field, i, j).finish(), [field, i, j]));
    const stop = stopFor(j);
    return <>
        <primitive object={group} />
        {i === 0 && <Sign at={[stop.x + 6, stop.y + 2.7, stop.z - 14]} title={stop.name}
            sub={(stop.pump ? "Fuel" : "Cabin") + (stop.side < 0 ? " →" : " ←")} />}
    </>;
}

export const Badlands = memo(function Badlands({ field, i, j, preview, distant, rock }: {
    field: Heightfield; i: number; j: number; preview: boolean; distant: boolean; rock: T.Material;
}) {
    const play = useContext(PlayContext);
    const geometry = useMemo(() => sandstone(field, i, j), [field, i, j]);
    useStrictModeDispose(geometry, geo => geo.dispose());
    return <>
        {geometry && <mesh ref={preview ? undefined : play?.registerCameraCollider} geometry={geometry} material={rock} dispose={null} castShadow={!distant} />}
        {geometry && !preview && <RigidBody type="fixed" colliders={false}>
            <TrimeshCollider args={[geometry.attributes.position!.array as Float32Array, geometry.index!.array as Uint32Array]} />
        </RigidBody>}
        {!distant && <Roadside field={field} i={i} j={j} />}
    </>;
});

export function Daylight() {
    const sky = useRef<T.Mesh>(null);
    const sun = useRef<T.DirectionalLight>(null);
    const target = useMemo(() => new T.Object3D(), []);
    const skyMaterial = useMemo(() => {
        const mat = new MeshBasicNodeMaterial({
            side: T.BackSide,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        });
        const sunDir = new T.Vector3(-0.48, 0.26, 1.0).normalize();
        const sunNode = vec3(sunDir.x, sunDir.y, sunDir.z);
        mat.colorNode = Fn(() => {
            const dir = normalize(positionLocal);
            const h = smoothstep(float(-0.08), float(0.56), dir.y);
            const base = mix(vec3(0.94, 0.72, 0.51), vec3(0.11, 0.45, 0.76), pow(h, float(0.54)));
            const s = max(dot(dir, sunNode), float(0.0));
            const glow = vec3(1.0, 0.63, 0.29).mul(pow(s, float(28.0))).mul(0.54);
            const disc = vec3(1.0, 0.8, 0.49).mul(smoothstep(float(0.998), float(0.9984), s));
            return base.add(glow).add(disc);
        })();
        return mat;
    }, []);
    useStrictModeDispose(skyMaterial, (m) => m.dispose());
    useFrame(({ camera }) => {
        sky.current?.position.copy(camera.position);
        if (!sun.current) return;
        const { x, z } = camera.position;
        target.position.set(Math.round(x), 0, Math.round(z));
        sun.current.position.set(-46, 58, 25).add(target.position);
    });
    return <>
        <color attach="background" args={["#fbe1bd"]} />
        <hemisphereLight args={["#fff8e9", "#d6ac8a", 1.45]} />
        <primitive object={target} />
        <directionalLight ref={sun} target={target} intensity={2.15} color="#ffebc7" castShadow
            shadow-mapSize={[1536, 1536]} shadow-normalBias={0.035} shadow-bias={-0.00015}
            shadow-camera-left={-52} shadow-camera-right={52} shadow-camera-top={52} shadow-camera-bottom={-52}
            shadow-camera-near={0.5} shadow-camera-far={175} />
        <mesh ref={sky} material={skyMaterial} renderOrder={-1000} raycast={() => {}}>
            <sphereGeometry args={[800, 32, 24]} />
        </mesh>
    </>;
}
