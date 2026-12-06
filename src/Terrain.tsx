import React, { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { ConvexHullCollider, CuboidCollider, RigidBody, useRapier, type RapierRigidBody } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { KhrHeightfield, createHeightfieldGeometry, isLiveRapierBody } from "@khr3/core";
import { type World } from "koota";
import { kolmoWorld } from "./ecs/index.js";
import { createWaveSpectrum, createWaveSurface, WaveField } from "./water.js";
import { usePhysicsClock } from "./water-react.js";
import {
    KolmoRadar,
    RADAR_BLIP_PROP_DYNAMIC,
    RADAR_BLIP_SELF,
    RADAR_BLIP_VEHICLE,
    type RadarSpec,
} from "./radar.js";
import {
    C12_DOOR_OPENING_HEIGHT,
    C12_DOOR_OPENING_WIDTH,
    C12_MODULE_METRES,
    C12_STOREY_METRES,
    buildRoadRibbonGeometry,
    createC12PieceGeometry,
    createC12TrianglePrismPoints,
    type KolmoC12Batch,
    type KolmoC12PieceKind,
    type KolmoRoadLike,
} from "./world.js";
import { usePlay, type ActiveWaterState } from "./playContext.js";

export interface TerrainProps {
    readonly heights: Float32Array;
    readonly segments: number | readonly [number, number];
    readonly size: readonly [number, number];
    readonly position?: [number, number, number];
    readonly color?: string;
}

export function Terrain({
    heights,
    segments,
    size,
    position = [0, 0, 0],
    color = "#3f4d38",
}: TerrainProps): React.JSX.Element {
    usePlay();
    const nrows = typeof segments === "number" ? segments : segments[0];
    const ncols = typeof segments === "number" ? segments : segments[1];
    const geometry = useMemo(
        () => createHeightfieldGeometry(heights, size[0], size[1], nrows, ncols),
        [heights, size[0], size[1], nrows, ncols],
    );
    const mountsRef = useRef(0);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) geometry.dispose();
            });
        };
    }, [geometry]);

    return (
        <KhrHeightfield heights={heights} segments={segments} size={size} position={position}>
            <mesh geometry={geometry} receiveShadow>
                <meshStandardMaterial color={color} roughness={0.92} />
            </mesh>
        </KhrHeightfield>
    );
}

const WATER_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform vec2 uOrigin;
uniform float uLevel;
uniform vec4 uDirKW[16];
uniform vec4 uAmp[16];
uniform int uWaveCount;
varying vec3 vWorld;

void main() {
    vec2 rest = position.xz + uOrigin;
    vec3 p = vec3(rest.x, uLevel, rest.y);
    for (int i = 0; i < 16; i++) {
        if (i >= uWaveCount) break;
        vec4 d = uDirKW[i];
        vec4 w = uAmp[i];
        float theta = d.z * (d.x * rest.x + d.y * rest.y) - d.w * uTime + w.z;
        p.x += w.w * d.x * cos(theta);
        p.z += w.w * d.y * cos(theta);
        p.y += w.x * sin(theta);
    }
    vWorld = p;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
uniform vec3 uSun;
uniform float uLevel;
uniform float uCrest;
varying vec3 vWorld;

void main() {
    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (n.y < 0.0) n = -n;
    float lift = clamp((vWorld.y - uLevel) / max(uCrest, 0.05) * 0.5 + 0.5, 0.0, 1.0);
    float diffuse = max(dot(n, uSun), 0.0);
    float heightBand = floor(lift * 4.0) / 3.0;
    float lightBand = floor(diffuse * 3.0) / 2.0;
    vec3 col = mix(uDeep, uShallow, clamp(heightBand * 0.65 + lightBand * 0.25, 0.0, 1.0));
    float foam = step(0.88, lift) * step(0.35, diffuse);
    col = mix(col, uFoam, foam);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
}
`;

const WATER_SUN = new THREE.Vector3(40, 60, 24).normalize();

function createOceanRestGeometry(sizeX: number, sizeZ: number, segX: number, segZ: number): THREE.BufferGeometry {
    const g = new THREE.PlaneGeometry(sizeX, sizeZ, segX, segZ);
    g.rotateX(-Math.PI / 2);
    return g;
}

export interface WaterProps {
    readonly level?: number;
    readonly size?: readonly [number, number];
    readonly segments?: number | readonly [number, number];
    readonly seed?: number;
    readonly waveCount?: number;
    readonly wavelength?: number;
    readonly amplitude?: number;
    readonly steepness?: number;
}

export function Water({
    level = 0,
    size = [576, 576],
    segments = 96,
    seed = 1,
    waveCount = 6,
    wavelength = 24,
    amplitude = 0.42,
    steepness = 0.75,
}: WaterProps): React.JSX.Element {
    const play = usePlay();
    const clock = usePhysicsClock();
    const count = Math.max(1, Math.min(16, Math.trunc(waveCount)));
    const segX = typeof segments === "number" ? segments : segments[0];
    const segZ = typeof segments === "number" ? segments : segments[1];

    const { field, surface } = useMemo(() => {
        const waves = createWaveSpectrum({ seed, count, wavelength, amplitude, steepness });
        const wf = new WaveField({ waves, level });
        return { field: wf, surface: createWaveSurface(wf) };
    }, [level, seed, count, wavelength, amplitude, steepness]);

    useLayoutEffect(() => {
        const active: ActiveWaterState = { surface, clock };
        play.waterRef.current = active;
        return () => {
            if (play.waterRef.current === active) play.waterRef.current = null;
        };
    }, [play, surface, clock]);

    const geometry = useMemo(
        () => createOceanRestGeometry(size[0], size[1], segX, segZ),
        [size[0], size[1], segX, segZ],
    );

    const material = useMemo(() => {
        const dirVecs = Array.from({ length: 16 }, () => new THREE.Vector4());
        const ampVecs = Array.from({ length: 16 }, () => new THREE.Vector4());
        const ds = new Float32Array(16 * 4);
        const as = new Float32Array(16 * 4);
        field.writeUniformBuffers(ds, as);
        for (let i = 0; i < field.count; i++) {
            const o = i * 4;
            dirVecs[i]!.set(ds[o]!, ds[o + 1]!, ds[o + 2]!, ds[o + 3]!);
            ampVecs[i]!.set(as[o]!, as[o + 1]!, as[o + 2]!, as[o + 3]!);
        }
        return new THREE.ShaderMaterial({
            vertexShader: WATER_VERTEX_SHADER,
            fragmentShader: WATER_FRAGMENT_SHADER,
            uniforms: {
                uTime: { value: 0 },
                uOrigin: { value: new THREE.Vector2(0, 0) },
                uLevel: { value: field.level },
                uDirKW: { value: dirVecs },
                uAmp: { value: ampVecs },
                uWaveCount: { value: field.count },
                uCrest: { value: field.maxCrest },
                uDeep: { value: new THREE.Color("#062f4d") },
                uShallow: { value: new THREE.Color("#1597a6") },
                uFoam: { value: new THREE.Color("#f2f8fb") },
                uSun: { value: WATER_SUN },
            },
        });
    }, [field]);

    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    geometry.dispose();
                    material.dispose();
                }
            });
        };
    }, [geometry, material]);

    useFrame((state) => {
        const cellX = size[0] / segX;
        const cellZ = size[1] / segZ;
        const cam = state.camera.position;
        (material.uniforms.uOrigin!.value as THREE.Vector2).set(
            Math.round(cam.x / cellX) * cellX,
            Math.round(cam.z / cellZ) * cellZ,
        );
        material.uniforms.uTime!.value = clock.time;
    });

    return <mesh geometry={geometry} material={material} frustumCulled={false} />;
}

const NOOP_RAYCAST = (): null => null;
const _stairEuler = new THREE.Euler();

function texHash2D(x: number, y: number): number {
    let h = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function createRoadCanvasTexture(maxAnisotropy: number, markings: boolean): THREE.CanvasTexture | null {
    if (typeof document === "undefined") return null;
    const S = 512;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const img = ctx.createImageData(S, S);
    const data = img.data;
    const asphaltL = Math.floor(S * 0.115);
    const asphaltR = Math.floor(S * 0.885);

    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            const idx = (y * S + x) * 4;
            const g1 = texHash2D(x, y);
            const g2 = texHash2D(x >> 1, y >> 1);
            if (x < asphaltL || x > asphaltR) {
                const edgeT = x < asphaltL ? 1 - x / asphaltL : (x - asphaltR) / (S - 1 - asphaltR);
                const pebble = (g1 * 0.65 + g2 * 0.35 - 0.5) * 40;
                data[idx] = Math.max(0, Math.min(255, 108 + edgeT * 34 + pebble));
                data[idx + 1] = Math.max(0, Math.min(255, 100 + edgeT * 28 + pebble * 0.94));
                data[idx + 2] = Math.max(0, Math.min(255, 88 + edgeT * 18 + pebble * 0.86));
                data[idx + 3] = 255;
            } else {
                const u = (x - asphaltL) / (asphaltR - asphaltL);
                const wear =
                    Math.exp(-Math.pow((u - 0.27) / 0.09, 2)) +
                    Math.exp(-Math.pow((u - 0.73) / 0.09, 2));
                const agg = (g1 * 0.68 + g2 * 0.32 - 0.5) * 24;
                const base = 42 + wear * 6 + agg;
                data[idx] = Math.max(0, Math.min(255, base));
                data[idx + 1] = Math.max(0, Math.min(255, base + 2));
                data[idx + 2] = Math.max(0, Math.min(255, base + 5));
                data[idx + 3] = 255;
            }
        }
    }
    ctx.putImageData(img, 0, 0);

    if (markings) {
        ctx.fillStyle = "#e6edf5";
        ctx.fillRect(asphaltL + 12, 0, 8, S);
        ctx.fillRect(asphaltR - 20, 0, 8, S);
        ctx.fillStyle = "#f59e0b";
        for (let y = 16; y < S; y += 128) {
            ctx.fillRect(S / 2 - 4, y, 8, 72);
        }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    tex.needsUpdate = true;
    return tex;
}

export interface RoadRibbonProps {
    readonly road: KolmoRoadLike;
    readonly markings?: boolean;
    /** Micro vertical lift in metres above the quantized heightfield (`default: 0.012`). */
    readonly yOffset?: number;
}

export function RoadRibbon({ road, markings = true, yOffset = 0.012 }: RoadRibbonProps): React.JSX.Element {
    usePlay();
    const { gl } = useThree();
    const maxAniso = gl.capabilities.getMaxAnisotropy();
    const geometry = useMemo(() => buildRoadRibbonGeometry(road), [road]);
    const texture = useMemo(() => createRoadCanvasTexture(maxAniso, markings), [maxAniso, markings]);
    const mountsRef = useRef(0);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    geometry.dispose();
                    texture?.dispose();
                }
            });
        };
    }, [geometry, texture]);

    return (
        <mesh geometry={geometry} position={[0, yOffset, 0]} receiveShadow raycast={NOOP_RAYCAST}>
            <meshStandardMaterial
                color={texture ? "#ffffff" : "#2f343d"}
                map={texture}
                roughness={0.85}
                metalness={0.04}
                polygonOffset
                polygonOffsetFactor={-2}
                polygonOffsetUnits={-2}
            />
        </mesh>
    );
}

function createC12FacadeTexture(maxAnisotropy: number): THREE.CanvasTexture | null {
    if (typeof document === "undefined") return null;
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#f2efe9";
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = "rgba(90, 84, 76, 0.24)";
    ctx.lineWidth = 2;
    for (let y = 32; y < S; y += 32) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(S, y);
        ctx.stroke();
    }
    ctx.fillStyle = "#293544";
    ctx.fillRect(38, 68, 68, 96);
    ctx.fillRect(150, 68, 68, 96);
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 4;
    ctx.strokeRect(38, 68, 68, 96);
    ctx.strokeRect(150, 68, 68, 96);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    tex.needsUpdate = true;
    return tex;
}

function createC12PaverTexture(maxAnisotropy: number): THREE.CanvasTexture | null {
    if (typeof document === "undefined") return null;
    const S = 128;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#c4beb3";
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = "rgba(55, 52, 48, 0.28)";
    ctx.lineWidth = 2;
    for (let i = 0; i <= S; i += 32) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, S);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(S, i);
        ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    tex.needsUpdate = true;
    return tex;
}

const C12_PIECE_STYLE: Readonly<
    Record<
        KolmoC12PieceKind,
        { color: string; roughness: number; metalness: number; tex: "facade" | "paver" | "none"; tintable: boolean }
    >
> = {
    FoundationSquare: { color: "#8a867e", roughness: 0.88, metalness: 0.05, tex: "paver", tintable: false },
    FoundationTriangle: { color: "#8a867e", roughness: 0.88, metalness: 0.05, tex: "paver", tintable: false },
    Street: { color: "#b8b2a6", roughness: 0.86, metalness: 0.04, tex: "paver", tintable: false },
    Wall: { color: "#ffffff", roughness: 0.68, metalness: 0.08, tex: "facade", tintable: true },
    Doorway: { color: "#f3efe6", roughness: 0.68, metalness: 0.08, tex: "none", tintable: true },
    DoorLeaf: { color: "#8c4a27", roughness: 0.48, metalness: 0.24, tex: "none", tintable: false },
    Floor: { color: "#949088", roughness: 0.82, metalness: 0.06, tex: "paver", tintable: false },
    FloorTriangle: { color: "#949088", roughness: 0.82, metalness: 0.06, tex: "paver", tintable: false },
    Roof: { color: "#8e949c", roughness: 0.72, metalness: 0.16, tex: "paver", tintable: false },
    RoofTriangle: { color: "#8e949c", roughness: 0.72, metalness: 0.16, tex: "paver", tintable: false },
    Stairs: { color: "#cbd5e1", roughness: 0.56, metalness: 0.28, tex: "none", tintable: false },
};

const C12_FACADE_PALETTE = [
    new THREE.Color("#f5f0e6"),
    new THREE.Color("#eadbc8"),
    new THREE.Color("#eef2f6"),
    new THREE.Color("#e3cdb3"),
    new THREE.Color("#dde4ec"),
];

function C12HingedDoorLeaf({
    pos,
    rotY,
    geometry,
}: {
    pos: [number, number, number];
    rotY: number;
    geometry: THREE.BufferGeometry;
}): React.JSX.Element {
    const { rapier, world: rapierWorld } = useRapier();
    const frameRef = useRef<RapierRigidBody | null>(null);
    const leafRef = useRef<RapierRigidBody | null>(null);
    const leafW = C12_DOOR_OPENING_WIDTH - 0.06;
    const leafH = C12_DOOR_OPENING_HEIGHT - 0.26;
    const hingeX = -leafW * 0.5;

    useEffect(() => {
        const anchorBody = frameRef.current;
        const doorBody = leafRef.current;
        if (
            !anchorBody ||
            !doorBody ||
            !isLiveRapierBody(rapierWorld, anchorBody) ||
            !isLiveRapierBody(rapierWorld, doorBody)
        ) {
            return;
        }
        const data = rapier.JointData.revolute(
            { x: hingeX, y: 1.25, z: 0 },
            { x: hingeX, y: 1.25, z: 0 },
            { x: 0, y: 1, z: 0 },
        );
        data.limitsEnabled = true;
        data.limits = [-1.62, 1.62];
        const joint = rapierWorld.createImpulseJoint(data, anchorBody, doorBody, true);
        joint.setContactsEnabled(false);
        (joint as RAPIER.UnitImpulseJoint).configureMotorPosition(0, 4.5, 1.8);
        return () => {
            if (rapierWorld.impulseJoints.contains(joint.handle)) rapierWorld.removeImpulseJoint(joint, true);
        };
    }, [rapier, rapierWorld, hingeX]);

    return (
        <group>
            <RigidBody ref={frameRef} type="fixed" colliders={false} position={pos} rotation={[0, rotY, 0]} />
            <RigidBody
                ref={leafRef}
                type="dynamic"
                colliders={false}
                position={pos}
                rotation={[0, rotY, 0]}
                mass={12}
                linearDamping={0.8}
                angularDamping={2.6}
                canSleep
            >
                <CuboidCollider args={[leafW * 0.5, leafH * 0.5, 0.03]} position={[0, 0.22 + leafH * 0.5, 0]} />
                <mesh geometry={geometry} castShadow receiveShadow>
                    <meshStandardMaterial color="#8c4a27" roughness={0.48} metalness={0.24} />
                </mesh>
            </RigidBody>
        </group>
    );
}

function C12BatchMesh({
    batch,
    facadeTex,
    paverTex,
    hingedDoors,
}: {
    batch: KolmoC12Batch;
    facadeTex: THREE.CanvasTexture | null;
    paverTex: THREE.CanvasTexture | null;
    hingedDoors: boolean;
}): React.JSX.Element {
    const meshRef = useRef<THREE.InstancedMesh | null>(null);
    const geometry = useMemo(() => createC12PieceGeometry(batch.kind), [batch.kind]);
    const style = C12_PIECE_STYLE[batch.kind];
    const mountsRef = useRef(0);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) geometry.dispose();
            });
        };
    }, [geometry]);

    const useDynamicDoors = batch.kind === "DoorLeaf" && hingedDoors;

    useEffect(() => {
        if (useDynamicDoors) return;
        const mesh = meshRef.current;
        if (!mesh) return;
        mesh.count = batch.count;
        mesh.instanceMatrix = new THREE.InstancedBufferAttribute(batch.matrices, 16);
        mesh.instanceMatrix.needsUpdate = true;

        if (style.tintable && batch.count > 0) {
            const colors = new Float32Array(batch.count * 3);
            const m = batch.matrices;
            for (let i = 0; i < batch.count; i++) {
                const o = i * 16;
                const bx = Math.round(m[o + 12]! / 12);
                const bz = Math.round(m[o + 14]! / 12);
                const h = Math.abs((Math.imul(bx, 73856093) ^ Math.imul(bz, 19349663)) | 0);
                const col = C12_FACADE_PALETTE[h % C12_FACADE_PALETTE.length]!;
                colors[i * 3] = col.r;
                colors[i * 3 + 1] = col.g;
                colors[i * 3 + 2] = col.b;
            }
            mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
            mesh.instanceColor.needsUpdate = true;
        }
        mesh.computeBoundingSphere();
    }, [batch, style.tintable, useDynamicDoors]);

    const poses = useMemo(() => {
        if (batch.kind === "Street" || (batch.kind === "DoorLeaf" && !useDynamicDoors)) return [];
        const items: Array<{ pos: [number, number, number]; rotY: number }> = [];
        const m = batch.matrices;
        for (let i = 0; i < batch.count; i++) {
            const o = i * 16;
            items.push({
                pos: [m[o + 12]!, m[o + 13]!, m[o + 14]!],
                rotY: Math.atan2(m[o + 8]!, m[o + 10]!),
            });
        }
        return items;
    }, [batch, useDynamicDoors]);

    if (useDynamicDoors) {
        return (
            <group>
                {poses.map((p, idx) => (
                    <C12HingedDoorLeaf key={idx} pos={p.pos} rotY={p.rotY} geometry={geometry} />
                ))}
            </group>
        );
    }

    const mapTex = style.tex === "facade" ? facadeTex : style.tex === "paver" ? paverTex : null;
    const stairSlopeLen = Math.hypot(C12_MODULE_METRES, C12_STOREY_METRES);
    const stairSlopePitch = -Math.atan2(C12_STOREY_METRES, C12_MODULE_METRES);
    const doorSideW = (C12_MODULE_METRES - C12_DOOR_OPENING_WIDTH) * 0.5;
    const doorDx = C12_DOOR_OPENING_WIDTH * 0.5 + doorSideW * 0.5;
    const doorLintelH = C12_STOREY_METRES - C12_DOOR_OPENING_HEIGHT;

    return (
        <group>
            <instancedMesh
                ref={meshRef}
                args={[geometry, undefined, Math.max(1, batch.count)]}
                castShadow
                receiveShadow
                raycast={NOOP_RAYCAST}
            >
                <meshStandardMaterial
                    color={style.color}
                    map={mapTex}
                    roughness={style.roughness}
                    metalness={style.metalness}
                />
            </instancedMesh>
            {poses.length > 0 && (
                <RigidBody type="fixed" colliders={false} friction={0.85}>
                    {poses.map((c, idx) => {
                        if (
                            batch.kind === "FoundationTriangle" ||
                            batch.kind === "FloorTriangle" ||
                            batch.kind === "RoofTriangle"
                        ) {
                            const range =
                                batch.kind === "FoundationTriangle"
                                    ? [-0.62, 0.21]
                                    : batch.kind === "FloorTriangle"
                                      ? [-0.1, 0.1]
                                      : [0, 0.28];
                            return (
                                <ConvexHullCollider
                                    key={idx}
                                    args={[createC12TrianglePrismPoints(range[0]!, range[1]!)]}
                                    position={c.pos}
                                    rotation={[0, c.rotY, 0]}
                                />
                            );
                        }
                        if (batch.kind === "Wall") {
                            return (
                                <CuboidCollider
                                    key={idx}
                                    args={[C12_MODULE_METRES * 0.5, C12_STOREY_METRES * 0.5, 0.11]}
                                    position={[c.pos[0], c.pos[1] + C12_STOREY_METRES * 0.5, c.pos[2]]}
                                    rotation={[0, c.rotY, 0]}
                                />
                            );
                        }
                        if (batch.kind === "Doorway") {
                            const cs = Math.cos(c.rotY);
                            const sn = Math.sin(c.rotY);
                            return (
                                <React.Fragment key={idx}>
                                    <CuboidCollider
                                        args={[doorSideW * 0.5, C12_STOREY_METRES * 0.5, 0.11]}
                                        position={[
                                            c.pos[0] - doorDx * cs,
                                            c.pos[1] + C12_STOREY_METRES * 0.5,
                                            c.pos[2] + doorDx * sn,
                                        ]}
                                        rotation={[0, c.rotY, 0]}
                                    />
                                    <CuboidCollider
                                        args={[doorSideW * 0.5, C12_STOREY_METRES * 0.5, 0.11]}
                                        position={[
                                            c.pos[0] + doorDx * cs,
                                            c.pos[1] + C12_STOREY_METRES * 0.5,
                                            c.pos[2] - doorDx * sn,
                                        ]}
                                        rotation={[0, c.rotY, 0]}
                                    />
                                    <CuboidCollider
                                        args={[C12_DOOR_OPENING_WIDTH * 0.5, doorLintelH * 0.5, 0.11]}
                                        position={[
                                            c.pos[0],
                                            c.pos[1] + C12_DOOR_OPENING_HEIGHT + doorLintelH * 0.5,
                                            c.pos[2],
                                        ]}
                                        rotation={[0, c.rotY, 0]}
                                    />
                                </React.Fragment>
                            );
                        }
                        if (batch.kind === "Stairs") {
                            _stairEuler.set(stairSlopePitch, c.rotY, 0, "YXZ").reorder("XYZ");
                            return (
                                <CuboidCollider
                                    key={idx}
                                    args={[C12_MODULE_METRES * 0.41, 0.08, stairSlopeLen * 0.5]}
                                    position={[c.pos[0], c.pos[1] + C12_STOREY_METRES * 0.5, c.pos[2]]}
                                    rotation={[_stairEuler.x, _stairEuler.y, _stairEuler.z]}
                                />
                            );
                        }
                        const halfY = batch.kind === "FoundationSquare" ? 0.2 : 0.1;
                        const offY = batch.kind === "FoundationSquare" ? 0.01 : batch.kind === "Roof" ? 0.09 : 0.0;
                        return (
                            <CuboidCollider
                                key={idx}
                                args={[C12_MODULE_METRES * 0.5, halfY, C12_MODULE_METRES * 0.5]}
                                position={[c.pos[0], c.pos[1] + offY, c.pos[2]]}
                                rotation={[0, c.rotY, 0]}
                            />
                        );
                    })}
                </RigidBody>
            )}
        </group>
    );
}

export interface SettlementProps {
    readonly batches: readonly KolmoC12Batch[];
    /** Mount `DoorLeaf` pieces as Rapier revolute-hinged physical doors (`default: true` up to `maxHingedDoors`). */
    readonly hingedDoors?: boolean;
    readonly maxHingedDoors?: number;
}

export function Settlement({
    batches,
    hingedDoors = true,
    maxHingedDoors = 64,
}: SettlementProps): React.JSX.Element | null {
    usePlay();
    const { gl } = useThree();
    const maxAniso = gl.capabilities.getMaxAnisotropy();
    const facadeTex = useMemo(() => createC12FacadeTexture(maxAniso), [maxAniso]);
    const paverTex = useMemo(() => createC12PaverTexture(maxAniso), [maxAniso]);
    const mountsRef = useRef(0);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    facadeTex?.dispose();
                    paverTex?.dispose();
                }
            });
        };
    }, [facadeTex, paverTex]);

    if (batches.length === 0) return null;

    return (
        <group name="KolmoC12Settlement">
            {batches.map((b) => (
                <C12BatchMesh
                    key={b.kind}
                    batch={b}
                    facadeTex={facadeTex}
                    paverTex={paverTex}
                    hingedDoors={hingedDoors && b.count <= maxHingedDoors}
                />
            ))}
        </group>
    );
}

export interface RadarProps {
    readonly spec?: RadarSpec;
    readonly world?: World;
    readonly size?: number;
}

export function Radar({ spec, world = kolmoWorld, size = 152 }: RadarProps = {}): React.JSX.Element {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const labelRef = useRef<HTMLDivElement | null>(null);
    const radar = useMemo(() => new KolmoRadar(spec), []);

    useEffect(() => {
        if (spec) radar.setSpec(spec);
    }, [radar, spec]);

    useEffect(() => {
        let frame = 0;
        const paint = (): void => {
            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            if (canvas && ctx) {
                const dpr = Math.min(2, window.devicePixelRatio || 1);
                const w = Math.round(size * dpr);
                if (canvas.width !== w || canvas.height !== w) {
                    canvas.width = w;
                    canvas.height = w;
                }
                radar.sample(world);

                const half = w * 0.5;
                const pad = 6 * dpr;
                const rad = half - pad;

                ctx.clearRect(0, 0, w, w);
                ctx.save();
                ctx.beginPath();
                ctx.arc(half, half, rad, 0, Math.PI * 2);
                ctx.fillStyle = "rgba(16, 20, 26, 0.9)";
                ctx.fill();
                ctx.clip();

                ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
                ctx.lineWidth = Math.max(1, dpr);
                ctx.beginPath();
                ctx.arc(half, half, rad * 0.5, 0, Math.PI * 2);
                ctx.moveTo(half - rad, half);
                ctx.lineTo(half + rad, half);
                ctx.moveTo(half, half - rad);
                ctx.lineTo(half, half + rad);
                ctx.stroke();

                if (radar.roadSegmentCount > 0) {
                    const segs = radar.roadSegments;
                    ctx.lineCap = "round";
                    for (let i = 0; i < radar.roadSegmentCount; i++) {
                        const o = i * 5;
                        const x0 = half + segs[o]! * rad;
                        const y0 = half - segs[o + 1]! * rad;
                        const x1 = half + segs[o + 2]! * rad;
                        const y1 = half - segs[o + 3]! * rad;
                        const roadPx = Math.max(2.5 * dpr, segs[o + 4]! * 2 * rad);
                        ctx.strokeStyle = "rgba(148, 163, 184, 0.42)";
                        ctx.lineWidth = roadPx;
                        ctx.beginPath();
                        ctx.moveTo(x0, y0);
                        ctx.lineTo(x1, y1);
                        ctx.stroke();
                    }
                }

                if (radar.footprintCount > 0) {
                    const fps = radar.footprintQuads;
                    ctx.fillStyle = "rgba(226, 214, 195, 0.55)";
                    for (let i = 0; i < radar.footprintCount; i++) {
                        const o = i * 5;
                        const cx = half + fps[o]! * rad;
                        const cy = half - fps[o + 1]! * rad;
                        const rw = Math.max(2 * dpr, fps[o + 2]! * 2 * rad);
                        const rh = Math.max(2 * dpr, fps[o + 3]! * 2 * rad);
                        ctx.save();
                        ctx.translate(cx, cy);
                        ctx.rotate(-fps[o + 4]!);
                        ctx.fillRect(-rw * 0.5, -rh * 0.5, rw, rh);
                        ctx.restore();
                    }
                }

                for (let i = radar.blipCount - 1; i >= 0; i--) {
                    const kind = radar.blipKinds[i]!;
                    const bx = half + radar.blipU[i]! * rad;
                    const by = half - radar.blipV[i]! * rad;
                    const yaw = radar.blipYaw[i]!;
                    if (kind === RADAR_BLIP_SELF) {
                        ctx.save();
                        ctx.translate(bx, by);
                        ctx.rotate(-yaw);
                        ctx.fillStyle = "#38bdf8";
                        ctx.beginPath();
                        ctx.moveTo(0, -6 * dpr);
                        ctx.lineTo(4.5 * dpr, 4.5 * dpr);
                        ctx.lineTo(0, 2 * dpr);
                        ctx.lineTo(-4.5 * dpr, 4.5 * dpr);
                        ctx.closePath();
                        ctx.fill();
                        ctx.restore();
                    } else if (kind === RADAR_BLIP_VEHICLE) {
                        ctx.save();
                        ctx.translate(bx, by);
                        ctx.rotate(-yaw);
                        ctx.fillStyle = "#f59e0b";
                        ctx.fillRect(-3 * dpr, -4.5 * dpr, 6 * dpr, 9 * dpr);
                        ctx.restore();
                    } else {
                        ctx.fillStyle = kind === RADAR_BLIP_PROP_DYNAMIC ? "#a7f3d0" : "#94a3b8";
                        ctx.beginPath();
                        ctx.arc(bx, by, 2.4 * dpr, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }

                ctx.restore();

                ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
                ctx.lineWidth = Math.max(1, dpr);
                ctx.beginPath();
                ctx.arc(half, half, rad, 0, Math.PI * 2);
                ctx.stroke();

                if (labelRef.current) {
                    const hdg = ((Math.round(((-radar.headingRad * 180) / Math.PI) % 360) + 360) % 360)
                        .toString()
                        .padStart(3, "0");
                    labelRef.current.textContent = `${Math.round(radar.range)}m · ${hdg}°`;
                }
            }
            frame = window.requestAnimationFrame(paint);
        };
        frame = window.requestAnimationFrame(paint);
        return () => window.cancelAnimationFrame(frame);
    }, [radar, size, world]);

    return (
        <div
            style={{
                position: "fixed",
                right: 12,
                bottom: 12,
                zIndex: 10,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
                pointerEvents: "none",
            }}
        >
            <canvas ref={canvasRef} style={{ width: size, height: size, display: "block" }} />
            <div
                ref={labelRef}
                style={{
                    padding: "2px 7px",
                    borderRadius: 3,
                    border: "1px solid rgba(148, 163, 184, 0.22)",
                    background: "rgba(16, 20, 26, 0.88)",
                    color: "#cbd5e1",
                    font: "600 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace",
                    fontVariantNumeric: "tabular-nums",
                }}
            />
        </div>
    );
}
