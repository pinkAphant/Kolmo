import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { ConvexHullCollider, CuboidCollider, RigidBody, useRapier, type RapierRigidBody } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { isLiveRapierBody } from "@khr3/core";
import { usePlay } from "./playContext.ts";
import { createKolmoFacadeTexture, createKolmoPaverTexture } from "./textures.ts";
import {
    C12_DOOR_OPENING_HEIGHT,
    C12_DOOR_OPENING_WIDTH,
    C12_MODULE_METRES,
    C12_STOREY_METRES,
    C12_WINDOW_HEIGHT,
    C12_WINDOW_SILL_Y,
    C12_WINDOW_WIDTH,
    createC12PieceGeometry,
    createC12TrianglePrismPoints,
    createC12WindowGlassGeometry,
    type KolmoC12Batch,
    type KolmoC12PieceKind,
} from "./world.ts";

const NOOP_RAYCAST = (): null => null;
const _stairEuler = new THREE.Euler();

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

export function C12HingedDoorLeaf({
    pos,
    rotY,
    geometry,
}: {
    readonly pos: [number, number, number];
    readonly rotY: number;
    readonly geometry: THREE.BufferGeometry;
}): React.JSX.Element {
    const { rapier, world: rapierWorld } = useRapier();
    const frameRef = useRef<RapierRigidBody | null>(null);
    const leafRef = useRef<RapierRigidBody | null>(null);
    const leafW = C12_DOOR_OPENING_WIDTH - 0.008;
    const leafH = C12_DOOR_OPENING_HEIGHT - 0.008;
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
            { x: hingeX, y: 1.075, z: 0 },
            { x: hingeX, y: 1.075, z: 0 },
            { x: 0, y: 1, z: 0 },
        );
        data.limitsEnabled = true;
        data.limits = [-1.52, 1.52];
        const joint = rapierWorld.createImpulseJoint(data, anchorBody, doorBody, true);
        joint.setContactsEnabled(false);
        (joint as RAPIER.UnitImpulseJoint).configureMotorPosition(0, 18, 8);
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
                linearDamping={0.8}
                angularDamping={2.6}
                canSleep
            >
                <CuboidCollider args={[leafW * 0.5, leafH * 0.5, 0.024]} position={[0, 0.004 + leafH * 0.5, 0]} mass={12} />
                <mesh geometry={geometry} castShadow receiveShadow>
                    <meshStandardMaterial color="#8c4a27" roughness={0.48} metalness={0.24} flatShading />
                </mesh>
            </RigidBody>
        </group>
    );
}

function renderC12PieceCollider(kind: KolmoC12PieceKind, pos: [number, number, number], rotY: number, key: React.Key): React.ReactNode {
    if (kind === "Street" || kind === "DoorLeaf") return null;
    if (kind === "FoundationTriangle" || kind === "FloorTriangle" || kind === "RoofTriangle") {
        const range = kind === "FoundationTriangle" ? [-0.60, 0.0] : kind === "FloorTriangle" ? [-0.16, 0.0] : [0, 0.28];
        return (
            <ConvexHullCollider
                key={key}
                args={[createC12TrianglePrismPoints(range[0]!, range[1]!)]}
                position={pos}
                rotation={[0, rotY, 0]}
            />
        );
    }
    if (kind === "Wall") {
        const pierW = (C12_MODULE_METRES - C12_WINDOW_WIDTH) * 0.5;
        const pierDx = C12_WINDOW_WIDTH * 0.5 + pierW * 0.5;
        const sillH = C12_WINDOW_SILL_Y;
        const lintelY0 = C12_WINDOW_SILL_Y + C12_WINDOW_HEIGHT;
        const lintelH = C12_STOREY_METRES - lintelY0;
        const cs = Math.cos(rotY);
        const sn = Math.sin(rotY);
        return (
            <React.Fragment key={key}>
                <CuboidCollider
                    args={[pierW * 0.5, C12_STOREY_METRES * 0.5, 0.11]}
                    position={[pos[0] - pierDx * cs, pos[1] + C12_STOREY_METRES * 0.5, pos[2] + pierDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider
                    args={[pierW * 0.5, C12_STOREY_METRES * 0.5, 0.11]}
                    position={[pos[0] + pierDx * cs, pos[1] + C12_STOREY_METRES * 0.5, pos[2] - pierDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider
                    args={[C12_WINDOW_WIDTH * 0.5, sillH * 0.5, 0.11]}
                    position={[pos[0], pos[1] + sillH * 0.5, pos[2]]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider
                    args={[C12_WINDOW_WIDTH * 0.5, lintelH * 0.5, 0.11]}
                    position={[pos[0], pos[1] + lintelY0 + lintelH * 0.5, pos[2]]}
                    rotation={[0, rotY, 0]}
                />
            </React.Fragment>
        );
    }
    if (kind === "Doorway") {
        const doorSideW = (C12_MODULE_METRES - C12_DOOR_OPENING_WIDTH) * 0.5;
        const doorDx = C12_DOOR_OPENING_WIDTH * 0.5 + doorSideW * 0.5;
        const doorLintelH = C12_STOREY_METRES - C12_DOOR_OPENING_HEIGHT;
        const cs = Math.cos(rotY);
        const sn = Math.sin(rotY);
        return (
            <React.Fragment key={key}>
                <CuboidCollider
                    args={[doorSideW * 0.5, C12_STOREY_METRES * 0.5, 0.11]}
                    position={[pos[0] - doorDx * cs, pos[1] + C12_STOREY_METRES * 0.5, pos[2] + doorDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider
                    args={[doorSideW * 0.5, C12_STOREY_METRES * 0.5, 0.11]}
                    position={[pos[0] + doorDx * cs, pos[1] + C12_STOREY_METRES * 0.5, pos[2] - doorDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider
                    args={[C12_DOOR_OPENING_WIDTH * 0.5, doorLintelH * 0.5, 0.11]}
                    position={[pos[0], pos[1] + C12_DOOR_OPENING_HEIGHT + doorLintelH * 0.5, pos[2]]}
                    rotation={[0, rotY, 0]}
                />
            </React.Fragment>
        );
    }
    if (kind === "Stairs") {
        const stairSlopeLen = Math.hypot(C12_MODULE_METRES, C12_STOREY_METRES);
        const stairSlopePitch = -Math.atan2(C12_STOREY_METRES, C12_MODULE_METRES);
        _stairEuler.set(stairSlopePitch, rotY, 0, "YXZ").reorder("XYZ");
        return (
            <CuboidCollider
                key={key}
                args={[C12_MODULE_METRES * 0.41, 0.08, stairSlopeLen * 0.5]}
                position={[pos[0], pos[1] + C12_STOREY_METRES * 0.5, pos[2]]}
                rotation={[_stairEuler.x, _stairEuler.y, _stairEuler.z]}
            />
        );
    }
    const halfY = kind === "FoundationSquare" ? 0.30 : kind === "Floor" ? 0.08 : 0.09;
    const offY = kind === "FoundationSquare" ? -0.30 : kind === "Floor" ? -0.08 : 0.09;
    return (
        <CuboidCollider
            key={key}
            args={[C12_MODULE_METRES * 0.5, halfY, C12_MODULE_METRES * 0.5]}
            position={[pos[0], pos[1] + offY, pos[2]]}
            rotation={[0, rotY, 0]}
        />
    );
}

export function C12SinglePiece({
    kind,
    position,
    yawStep,
}: {
    readonly kind: KolmoC12PieceKind;
    readonly position: [number, number, number];
    readonly yawStep: number;
}): React.JSX.Element {
    const geo = useMemo(() => createC12PieceGeometry(kind), [kind]);
    const leafGeo = useMemo(() => (kind === "Doorway" ? createC12PieceGeometry("DoorLeaf") : null), [kind]);
    const glassGeo = useMemo(() => (kind === "Wall" ? createC12WindowGlassGeometry() : null), [kind]);
    const style = C12_PIECE_STYLE[kind];
    const tex = useMemo(
        () => (style.tex === "facade" ? createKolmoFacadeTexture() : style.tex === "paver" ? createKolmoPaverTexture() : null),
        [style.tex],
    );

    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    geo.dispose();
                    leafGeo?.dispose();
                    glassGeo?.dispose();
                    tex?.dispose();
                }
            });
        };
    }, [geo, leafGeo, glassGeo, tex]);

    const rotY = (yawStep * Math.PI) / 6;
    if (kind === "DoorLeaf") {
        return <C12HingedDoorLeaf pos={position} rotY={rotY} geometry={geo} />;
    }

    return (
        <group>
            <mesh geometry={geo} position={position} rotation={[0, rotY, 0]} castShadow receiveShadow>
                <meshStandardMaterial
                    color={style.color}
                    map={tex}
                    roughness={style.roughness}
                    metalness={style.metalness}
                    flatShading
                />
            </mesh>
            {glassGeo ? (
                <mesh geometry={glassGeo} position={position} rotation={[0, rotY, 0]}>
                    <meshStandardMaterial
                        color="#bae6fd"
                        transparent
                        opacity={0.26}
                        roughness={0.08}
                        metalness={0.18}
                        depthWrite={false}
                    />
                </mesh>
            ) : null}
            {kind !== "Street" ? (
                <RigidBody type="fixed" colliders={false} friction={0.85}>
                    {renderC12PieceCollider(kind, position, rotY, 0)}
                </RigidBody>
            ) : null}
            {kind === "Doorway" && leafGeo ? (
                <C12HingedDoorLeaf pos={position} rotY={rotY} geometry={leafGeo} />
            ) : null}
        </group>
    );
}

function C12BatchMesh({
    batch,
    facadeTex,
    paverTex,
    hingedDoors,
}: {
    readonly batch: KolmoC12Batch;
    readonly facadeTex: THREE.DataTexture;
    readonly paverTex: THREE.DataTexture;
    readonly hingedDoors: boolean;
}): React.JSX.Element | null {
    const meshRef = useRef<THREE.InstancedMesh | null>(null);
    const glassMeshRef = useRef<THREE.InstancedMesh | null>(null);
    const geometry = useMemo(() => createC12PieceGeometry(batch.kind), [batch.kind]);
    const glassGeometry = useMemo(
        () => (batch.kind === "Wall" ? createC12WindowGlassGeometry() : null),
        [batch.kind],
    );
    const style = C12_PIECE_STYLE[batch.kind];
    const mountsRef = useRef(0);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    geometry.dispose();
                    glassGeometry?.dispose();
                }
            });
        };
    }, [geometry, glassGeometry]);

    const poses = useMemo(() => {
        if (batch.kind === "Street" || (batch.kind === "DoorLeaf" && !hingedDoors)) return [];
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
    }, [batch, hingedDoors]);

    useEffect(() => {
        if (batch.kind === "DoorLeaf") return;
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

        const glassMesh = glassMeshRef.current;
        if (glassMesh) {
            glassMesh.count = batch.count;
            glassMesh.instanceMatrix = new THREE.InstancedBufferAttribute(batch.matrices, 16);
            glassMesh.instanceMatrix.needsUpdate = true;
            glassMesh.computeBoundingSphere();
        }
    }, [batch, style.tintable]);

    // Never render static fake DoorLeaf meshes: every DoorLeaf is an articulated Rapier door (or open archway if hingedDoors=false).
    if (batch.kind === "DoorLeaf") {
        if (!hingedDoors) return null;
        return (
            <group>
                {poses.map((p, idx) => (
                    <C12HingedDoorLeaf key={idx} pos={p.pos} rotY={p.rotY} geometry={geometry} />
                ))}
            </group>
        );
    }

    const mapTex = style.tex === "facade" ? facadeTex : style.tex === "paver" ? paverTex : null;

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
                    flatShading
                />
            </instancedMesh>
            {glassGeometry ? (
                <instancedMesh
                    ref={glassMeshRef}
                    args={[glassGeometry, undefined, Math.max(1, batch.count)]}
                    raycast={NOOP_RAYCAST}
                >
                    <meshStandardMaterial
                        color="#bae6fd"
                        transparent
                        opacity={0.26}
                        roughness={0.08}
                        metalness={0.18}
                        depthWrite={false}
                    />
                </instancedMesh>
            ) : null}
            {poses.length > 0 ? (
                <RigidBody type="fixed" colliders={false} friction={0.85}>
                    {poses.map((c, idx) => renderC12PieceCollider(batch.kind, c.pos, c.rotY, idx))}
                </RigidBody>
            ) : null}
        </group>
    );
}

export interface SettlementProps {
    readonly batches: readonly KolmoC12Batch[];
    /** Mount all `DoorLeaf` pieces as physical Rapier revolute-hinged doors (`default: true`; never paints static fake doors). */
    readonly hingedDoors?: boolean;
}

export function Settlement({
    batches,
    hingedDoors = true,
}: SettlementProps): React.JSX.Element | null {
    usePlay();
    const facadeTex = useMemo(() => createKolmoFacadeTexture(), []);
    const paverTex = useMemo(() => createKolmoPaverTexture(), []);
    const mountsRef = useRef(0);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    facadeTex.dispose();
                    paverTex.dispose();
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
                    hingedDoors={hingedDoors}
                />
            ))}
        </group>
    );
}
