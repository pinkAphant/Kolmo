import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
    ConvexHullCollider,
    RigidBody,
    useRapier,
    type CollisionEnterPayload,
    type ContactForcePayload,
    type RapierRigidBody,
} from "@react-three/rapier";
import { isLiveRapierBody, type KhrAssetBundle } from "@khr3/core";
import { useKhrGlb } from "@khr3/core/react";
import { KolmoAssetBoundary, usePlayBuoyancy } from "./playContext.ts";
import { ECCTRL_EXCLUDE_RAY_USERDATA, shatterGeometryIntoOctants, type ShatterShard } from "./shatter.ts";
import { buildSuikaPolyhedronData } from "./suika.tsx";

export type JunkStrikeImpulse = readonly [number, number, number];
type JunkStrike = (impulse: JunkStrikeImpulse) => void;

const junkStrikes = new Map<number, JunkStrike>();

/** Registers a live junk body so a hitscan shot can fracture it without a car impact. */
export function registerJunkStrike(bodyHandle: number, strike: JunkStrike): () => void {
    junkStrikes.set(bodyHandle, strike);
    return () => {
        if (junkStrikes.get(bodyHandle) === strike) junkStrikes.delete(bodyHandle);
    };
}

/** Fractures the junk body with this Rapier handle. Returns false when the handle is not junk. */
export function strikeBreakableJunk(bodyHandle: number, impulse: JunkStrikeImpulse): boolean {
    const strike = junkStrikes.get(bodyHandle);
    if (!strike) return false;
    strike(impulse);
    return true;
}

export interface BreakableJunkProps {
    readonly id?: string;
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly linearVelocity?: [number, number, number];
    readonly radiusM?: number;
    readonly massKg?: number;
    readonly color?: string;
    readonly seed?: number;
    /** Optional `.glb` URL or pre-loaded `KhrAssetBundle`; defaults to a procedural `[1, 1, 1]` SI salvage rock/crate. */
    readonly src?: string;
    readonly bundle?: KhrAssetBundle;
    /** Relative collision speed in `m/s` that triggers octant fracture (`default: 5.5`). */
    readonly breakSpeed?: number;
    /** Outward radial fracture speed added to each convex shard (`default: 3.4`). */
    readonly burstSpeed?: number;
    readonly fixed?: boolean;
    /** Enable Gerstner `<Water>` buoyancy for both the intact prop and its fractured octant shards. */
    readonly buoyant?: boolean;
    readonly onBreak?: (shardCount: number, worldPos: [number, number, number]) => void;
}

interface LiveShardState {
    readonly shard: ShatterShard;
    readonly position: [number, number, number];
    readonly velocity: [number, number, number];
    readonly massKg: number;
}

const _invExtractRoot = new THREE.Matrix4();
const _meshExtractMat = new THREE.Matrix4();
const _fractureQuat = new THREE.Quaternion();
const _fractureOffset = new THREE.Vector3();
const _fractureDir = new THREE.Vector3();

function extractFirstMeshGeometryAndColor(
    root: THREE.Object3D,
    fallbackColor: string,
): { geometry: THREE.BufferGeometry; color: string } | null {
    root.updateMatrixWorld(true);
    _invExtractRoot.copy(root.matrixWorld).invert();
    let pickedGeo: THREE.BufferGeometry | null = null;
    let pickedColor = fallbackColor;
    root.traverse((obj) => {
        if (pickedGeo || !(obj as THREE.Mesh).isMesh) return;
        const mesh = obj as THREE.Mesh;
        if (!mesh.geometry) return;
        const cloned = mesh.geometry.clone();
        _meshExtractMat.copy(_invExtractRoot).multiply(mesh.matrixWorld);
        cloned.applyMatrix4(_meshExtractMat);
        pickedGeo = cloned;
        const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        if (mat && "color" in mat && (mat as THREE.MeshStandardMaterial).color instanceof THREE.Color) {
            pickedColor = `#${(mat as THREE.MeshStandardMaterial).color.getHexString()}`;
        }
    });
    return pickedGeo ? { geometry: pickedGeo, color: pickedColor } : null;
}

function extractHullVertices(geo: THREE.BufferGeometry): Float32Array {
    const pos = geo.getAttribute("position");
    const unique: number[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const k = `${Math.round(x * 2000)},${Math.round(y * 2000)},${Math.round(z * 2000)}`;
        if (!seen.has(k)) {
            seen.add(k);
            unique.push(x, y, z);
        }
    }
    return new Float32Array(unique);
}

function BreakableShardBody({
    item,
    color,
    buoyant,
}: {
    readonly item: LiveShardState;
    readonly color: string;
    readonly buoyant: boolean;
}): React.JSX.Element {
    const rbRef = useRef<RapierRigidBody | null>(null);
    usePlayBuoyancy(buoyant, () => rbRef.current);
    return (
        <RigidBody
            ref={rbRef}
            type="dynamic"
            colliders={false}
            position={item.position}
            linearVelocity={item.velocity}
            linearDamping={0.16}
            angularDamping={0.24}
            userData={ECCTRL_EXCLUDE_RAY_USERDATA}
        >
            <ConvexHullCollider
                args={[item.shard.hullVertices]}
                mass={item.massKg}
                friction={0.72}
                restitution={0.22}
            />
            <mesh geometry={item.shard.geometry} userData={ECCTRL_EXCLUDE_RAY_USERDATA} castShadow receiveShadow>
                <meshStandardMaterial color={color} roughness={0.82} metalness={0.18} flatShading />
            </mesh>
        </RigidBody>
    );
}

function MountedBreakableJunk({
    position = [0, 1.5, 0],
    rotation,
    linearVelocity,
    radiusM = 1.05,
    massKg = 80,
    color = "#8b7355",
    seed = 1,
    bundle,
    breakSpeed = 5.5,
    burstSpeed = 3.4,
    fixed = false,
    buoyant = false,
    onBreak,
}: Omit<BreakableJunkProps, "src">): React.JSX.Element {
    const { world: rapierWorld } = useRapier();
    const bodyRef = useRef<RapierRigidBody | null>(null);
    const brokenRef = useRef(false);
    const unregisterStrikeRef = useRef<(() => void) | null>(null);
    const [shards, setShards] = useState<readonly LiveShardState[] | null>(null);

    usePlayBuoyancy(Boolean(buoyant && !fixed && !shards), () => bodyRef.current);

    const source = useMemo(() => {
        if (bundle) {
            const extracted = extractFirstMeshGeometryAndColor(bundle.scene, color);
            if (extracted) {
                return {
                    geometry: extracted.geometry,
                    hullVertices: extractHullVertices(extracted.geometry),
                    color: extracted.color,
                };
            }
        }
        const poly = buildSuikaPolyhedronData(
            {
                tier: 4,
                label: "Salvage Target",
                radiusM,
                massKg,
                color,
                detail: 1,
                irregularity: 0.2,
            },
            seed * 131 + 7,
        );
        return { geometry: poly.geometry, hullVertices: poly.hullVertices, color };
    }, [bundle, radiusM, massKg, color, seed]);

    useEffect(() => {
        return () => {
            source.geometry.dispose();
        };
    }, [source]);

    useEffect(() => {
        return () => {
            if (!shards) return;
            for (let i = 0; i < shards.length; i++) {
                shards[i]!.shard.geometry.dispose();
            }
        };
    }, [shards]);

    const triggerFracture = useCallback(
        (impactVel?: { x: number; y: number; z: number }) => {
            if (brokenRef.current) return;
            brokenRef.current = true;
            unregisterStrikeRef.current?.();
            unregisterStrikeRef.current = null;

            const rb = bodyRef.current;
            const live = rb && isLiveRapierBody(rapierWorld, rb) ? rb : null;
            const t = live ? live.translation() : { x: position[0], y: position[1], z: position[2] };
            const q = live ? live.rotation() : { x: 0, y: 0, z: 0, w: 1 };
            const baseVel = live && !fixed ? live.linvel() : { x: 0, y: 0, z: 0 };
            _fractureQuat.set(q.x, q.y, q.z, q.w);

            const octants = shatterGeometryIntoOctants(source.geometry);
            if (octants.length === 0) return;

            const perMass = Math.max(1.5, massKg / octants.length);
            const built: LiveShardState[] = octants.map((shard) => {
                _fractureOffset
                    .set(shard.localOffset[0], shard.localOffset[1], shard.localOffset[2])
                    .applyQuaternion(_fractureQuat);
                _fractureDir.copy(_fractureOffset);
                if (_fractureDir.lengthSq() > 1e-6) _fractureDir.normalize();
                else _fractureDir.set(0, 1, 0);
                return {
                    shard,
                    position: [t.x + _fractureOffset.x, t.y + _fractureOffset.y, t.z + _fractureOffset.z],
                    velocity: [
                        baseVel.x + (impactVel?.x ?? 0) * 0.22 + _fractureDir.x * burstSpeed,
                        baseVel.y + (impactVel?.y ?? 0) * 0.22 + _fractureDir.y * burstSpeed,
                        baseVel.z + (impactVel?.z ?? 0) * 0.22 + _fractureDir.z * burstSpeed,
                    ],
                    massKg: perMass,
                };
            });
            setShards(built);
            onBreak?.(built.length, [t.x, t.y, t.z]);
        },
        [rapierWorld, position, fixed, source.geometry, massKg, burstSpeed, onBreak],
    );

    const triggerFractureRef = useRef(triggerFracture);
    triggerFractureRef.current = triggerFracture;

    const bindBody = useCallback((rb: RapierRigidBody | null) => {
        unregisterStrikeRef.current?.();
        unregisterStrikeRef.current = null;
        bodyRef.current = rb;
        if (!rb) return;
        const handle = rb.handle;
        unregisterStrikeRef.current = registerJunkStrike(handle, (impulse) => {
            triggerFractureRef.current({ x: impulse[0], y: impulse[1], z: impulse[2] });
        });
    }, []);

    useEffect(() => {
        return () => {
            unregisterStrikeRef.current?.();
            unregisterStrikeRef.current = null;
        };
    }, []);

    const handleCollisionEnter = useCallback(
        (payload: CollisionEnterPayload) => {
            if (brokenRef.current) return;
            const selfBody = bodyRef.current;
            const otherBody = payload.other.rigidBody ?? null;
            const vSelf =
                selfBody && !fixed && isLiveRapierBody(rapierWorld, selfBody)
                    ? selfBody.linvel()
                    : { x: 0, y: 0, z: 0 };
            const vOther =
                otherBody && isLiveRapierBody(rapierWorld, otherBody)
                    ? otherBody.linvel()
                    : { x: 0, y: 0, z: 0 };
            const relSpeed = Math.hypot(vOther.x - vSelf.x, vOther.y - vSelf.y, vOther.z - vSelf.z);
            if (relSpeed >= breakSpeed) {
                triggerFracture(vOther);
            }
        },
        [rapierWorld, fixed, breakSpeed, triggerFracture],
    );

    const handleContactForce = useCallback(
        (payload: ContactForcePayload) => {
            if (brokenRef.current) return;
            const dt = rapierWorld.timestep > 0 ? rapierWorld.timestep : 1 / 60;
            const impulseNs = payload.totalForceMagnitude * dt;
            if (impulseNs >= massKg * breakSpeed * 0.65) {
                triggerFracture();
            }
        },
        [rapierWorld, massKg, breakSpeed, triggerFracture],
    );

    if (shards) {
        return (
            <>
                {shards.map((item) => (
                    <BreakableShardBody key={item.shard.index} item={item} color={source.color} buoyant={buoyant} />
                ))}
            </>
        );
    }

    return (
        <RigidBody
            ref={bindBody}
            type={fixed ? "fixed" : "dynamic"}
            colliders={false}
            position={position}
            {...(rotation ? { rotation } : {})}
            {...(linearVelocity && !fixed ? { linearVelocity } : {})}
            linearDamping={0.15}
            angularDamping={0.25}
            onCollisionEnter={handleCollisionEnter}
            onContactForce={handleContactForce}
        >
            <ConvexHullCollider args={[source.hullVertices]} mass={massKg} friction={0.76} restitution={0.18} />
            <mesh geometry={source.geometry} castShadow receiveShadow>
                <meshStandardMaterial color={source.color} roughness={0.8} metalness={0.2} flatShading />
            </mesh>
        </RigidBody>
    );
}

function LoadedBreakableJunk({ src, ...rest }: Omit<BreakableJunkProps, "bundle"> & { readonly src: string }): React.JSX.Element {
    const bundle = useKhrGlb(src);
    return <MountedBreakableJunk {...rest} bundle={bundle} />;
}

/**
 * 1-tag destructible target / asteroid / salvage prop for `<Game>`:
 * Fractures into 8 volumetric convex-hull octants via `shatterGeometryIntoOctants` when hit above `breakSpeed`.
 */
export function BreakableJunk(props: BreakableJunkProps): React.JSX.Element {
    if (props.src && !props.bundle) {
        const { src, bundle: _b, ...rest } = props;
        return (
            <KolmoAssetBoundary>
                <LoadedBreakableJunk {...rest} src={src} />
            </KolmoAssetBoundary>
        );
    }
    const { src: _s, ...rest } = props;
    return <MountedBreakableJunk {...rest} />;
}
