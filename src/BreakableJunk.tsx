import { useKhrGlb } from "./runtime/useKhrGlb.ts";
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { mergeOwnedGeometries } from "@khr3/cad/mesh";
import {
    ConvexHullCollider,
    RigidBody,
    useRapier,
    type CollisionEnterPayload,
    type ContactForcePayload,
    type RapierRigidBody,
} from "@pinkaphant/react-three-rapier";
import { isLiveRapierBody } from "@khr3/r3f/assembly";
import { type KolmoAssetBundle } from "./cad/bundle.ts";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
import { KolmoAssetBoundary, PlayContext, usePlayBuoyancy, useStrictModeDispose } from "./playContext.ts";
import { ECCTRL_EXCLUDE_RAY_USERDATA, shatterGeometryIntoOctants, type ShatterShard } from "./shatter.ts";
import { buildSuikaPolyhedronData, extractConvexHullVertices } from "./Suika.tsx";

const DEFAULT_JUNK_ORIGIN: [number, number, number] = Object.freeze([0, 1.5, 0]) as [number, number, number];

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
    /** Optional `.glb` URL or pre-loaded `KolmoAssetBundle`; defaults to a procedural `[1, 1, 1]` SI salvage rock/crate. */
    readonly src?: string;
    readonly bundle?: KolmoAssetBundle;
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
    readonly quaternion: [number, number, number, number];
    readonly velocity: [number, number, number];
    readonly massKg: number;
}

const _invExtractRoot = new THREE.Matrix4();
const _meshExtractMat = new THREE.Matrix4();
const _fractureEuler = new THREE.Euler();
const _fractureQuat = new THREE.Quaternion();
const _fractureOffset = new THREE.Vector3();
const _fractureDir = new THREE.Vector3();

function extractBundleGeometryAndColor(
    root: THREE.Object3D,
    fallbackColor: string,
): { geometry: THREE.BufferGeometry; color: string } | null {
    root.updateMatrixWorld(true);
    _invExtractRoot.copy(root.matrixWorld).invert();
    const parts: THREE.BufferGeometry[] = [];
    let pickedColor = fallbackColor;
    let hasColor = false;
    root.traverse((obj) => {
        if (!(obj as THREE.Mesh).isMesh || !obj.visible) return;
        const mesh = obj as THREE.Mesh;
        if (!mesh.geometry || !mesh.geometry.getAttribute("position")) return;
        const nonIdx = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        _meshExtractMat.copy(_invExtractRoot).multiply(mesh.matrixWorld);
        nonIdx.applyMatrix4(_meshExtractMat);
        // Strip incompatible optional attributes so mergeGeometries succeeds across multi-part GLBs
        for (const attrName of Object.keys(nonIdx.attributes)) {
            if (attrName !== "position") nonIdx.deleteAttribute(attrName);
        }
        nonIdx.computeVertexNormals();
        parts.push(nonIdx);
        if (!hasColor) {
            const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
            if (mat && "color" in mat && (mat as THREE.MeshStandardMaterial).color instanceof THREE.Color) {
                pickedColor = `#${(mat as THREE.MeshStandardMaterial).color.getHexString()}`;
                hasColor = true;
            }
        }
    });
    if (parts.length === 0) return null;
    if (parts.length === 1) return { geometry: parts[0]!, color: pickedColor };
    const merged = mergeOwnedGeometries(parts);
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    return { geometry: merged, color: pickedColor };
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
    const getBody = useCallback(() => rbRef.current, []);
    usePlayBuoyancy(buoyant, getBody);
    const hullArgs = useMemo<[Float32Array]>(() => [item.shard.hullVertices], [item.shard.hullVertices]);
    return (
        <RigidBody
            ref={rbRef}
            type="dynamic"
            colliders={false}
            position={item.position}
            quaternion={item.quaternion}
            linearVelocity={item.velocity}
            linearDamping={0.16}
            angularDamping={0.24}
            userData={ECCTRL_EXCLUDE_RAY_USERDATA}
        >
            <ConvexHullCollider
                args={hullArgs}
                mass={item.massKg}
                friction={0.72}
                restitution={0.22}
            />
            <mesh geometry={item.shard.geometry} dispose={null} userData={ECCTRL_EXCLUDE_RAY_USERDATA} castShadow receiveShadow>
                <meshStandardMaterial color={color} roughness={0.82} metalness={0.18} flatShading />
            </mesh>
        </RigidBody>
    );
}

function MountedBreakableJunk({
    position = DEFAULT_JUNK_ORIGIN,
    rotation,
    linearVelocity,
    radiusM = 1.05,
    massKg,
    color = "#8b7355",
    seed = 1,
    bundle,
    breakSpeed = 5.5,
    burstSpeed = 3.4,
    fixed = false,
    buoyant = false,
    onBreak,
}: Omit<BreakableJunkProps, "src">): React.JSX.Element {
    const play = useContext(PlayContext);
    const { world: rapierWorld } = useRapier();
    const bodyRef = useRef<RapierRigidBody | null>(null);
    const brokenRef = useRef(false);
    const unregisterStrikeRef = useRef<(() => void) | null>(null);
    const [shards, setShards] = useState<readonly LiveShardState[] | null>(null);
    const defaultDensity = buoyant ? 520 : 1450;

    const px = position[0];
    const py = position[1];
    const pz = position[2];
    const stablePos = useMemo<[number, number, number]>(() => [px, py, pz], [px, py, pz]);
    const rx = rotation?.[0];
    const ry = rotation?.[1];
    const rz = rotation?.[2];
    const stableRot = useMemo<[number, number, number] | undefined>(
        () => (rx !== undefined && ry !== undefined && rz !== undefined ? [rx, ry, rz] : undefined),
        [rx, ry, rz],
    );
    const vx = linearVelocity?.[0];
    const vy = linearVelocity?.[1];
    const vz = linearVelocity?.[2];
    const stableVel = useMemo<[number, number, number] | undefined>(
        () => (vx !== undefined && vy !== undefined && vz !== undefined ? [vx, vy, vz] : undefined),
        [vx, vy, vz],
    );

    const getBody = useCallback(() => bodyRef.current, []);
    usePlayBuoyancy(Boolean(buoyant && !fixed && !shards), getBody);

    const source = useMemo(() => {
        if (bundle) {
            const extracted = extractBundleGeometryAndColor(bundle.scene, color);
            if (extracted) {
                return {
                    geometry: extracted.geometry,
                    hullVertices: extractConvexHullVertices(extracted.geometry),
                    color: extracted.color,
                };
            }
        }
        const poly = buildSuikaPolyhedronData(
            {
                tier: 4,
                label: "Salvage Boulder",
                radiusM,
                massKg: massKg ?? 80,
                color,
                detail: 1,
                irregularity: 0.18,
            },
            seed * 131 + 7,
        );
        return { geometry: poly.geometry, hullVertices: poly.hullVertices, color };
    }, [bundle, radiusM, massKg, color, seed]);

    const sourceHullArgs = useMemo<[Float32Array]>(() => [source.hullVertices], [source.hullVertices]);

    useStrictModeDispose(source, (s) => s.geometry.dispose());
    useStrictModeDispose(shards, (list) => {
        for (let i = 0; i < list.length; i++) {
            list[i]!.shard.geometry.dispose();
        }
    });

    const triggerFracture = useCallback(
        (impactVel?: { x: number; y: number; z: number }) => {
            if (brokenRef.current) return;
            brokenRef.current = true;
            unregisterStrikeRef.current?.();
            unregisterStrikeRef.current = null;

            const rb = bodyRef.current;
            const live = rb && isLiveRapierBody(rapierWorld, rb) ? rb : null;
            const t = live ? live.translation() : { x: position[0], y: position[1], z: position[2] };
            const baseVel = live && !fixed ? live.linvel() : { x: 0, y: 0, z: 0 };
            if (live) {
                const q = live.rotation();
                _fractureQuat.set(q.x, q.y, q.z, q.w);
            } else if (rotation) {
                _fractureEuler.set(rotation[0], rotation[1], rotation[2]);
                _fractureQuat.setFromEuler(_fractureEuler);
            } else {
                _fractureQuat.set(0, 0, 0, 1);
            }
            const shardQuat: [number, number, number, number] = [
                _fractureQuat.x,
                _fractureQuat.y,
                _fractureQuat.z,
                _fractureQuat.w,
            ];

            const octants = shatterGeometryIntoOctants(source.geometry);
            if (octants.length === 0) return;

            const resolvedMass =
                massKg ?? (live && !fixed && live.mass() > 0 ? live.mass() : Math.max(24, (4 / 3) * Math.PI * radiusM ** 3 * defaultDensity));
            const perMass = Math.max(1.5, resolvedMass / octants.length);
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
                    quaternion: shardQuat,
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
        [rapierWorld, position, rotation, fixed, source.geometry, massKg, radiusM, defaultDensity, burstSpeed, onBreak],
    );

    const triggerFractureRef = useRef(triggerFracture);
    useLayoutEffect(() => { triggerFractureRef.current = triggerFracture; }, [triggerFracture]);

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
            const dt = rapierWorld.timestep;
            if (dt <= 0) return;
            const impulseNs = payload.totalForceMagnitude * dt;
            const selfBody = bodyRef.current;
            const liveMass =
                massKg ?? (selfBody && !fixed && isLiveRapierBody(rapierWorld, selfBody) && selfBody.mass() > 0 ? selfBody.mass() : 80);
            if (impulseNs >= liveMass * breakSpeed * 0.65) {
                triggerFracture();
            }
        },
        [rapierWorld, fixed, massKg, breakSpeed, triggerFracture],
    );

    const attachCameraMesh = useCallback(
        (mesh: THREE.Mesh | null) => {
            if (!fixed || !play) return;
            return play.registerCameraCollider(mesh);
        },
        [fixed, play],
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
            position={stablePos}
            {...(stableRot ? { rotation: stableRot } : {})}
            {...(stableVel && !fixed ? { linearVelocity: stableVel } : {})}
            linearDamping={0.15}
            angularDamping={0.25}
            onCollisionEnter={handleCollisionEnter}
            onContactForce={handleContactForce}
        >
            <ConvexHullCollider
                args={sourceHullArgs}
                {...(massKg !== undefined ? { mass: massKg } : { density: defaultDensity })}
                friction={0.76}
                restitution={0.18}
            />
            <mesh ref={attachCameraMesh} geometry={source.geometry} dispose={null} castShadow receiveShadow>
                <meshStandardMaterial color={source.color} roughness={0.8} metalness={0.14} flatShading />
            </mesh>
        </RigidBody>
    );
}

function LoadedBreakableJunk({ src, ...rest }: Omit<BreakableJunkProps, "bundle"> & { readonly src: string }): React.JSX.Element {
    const asset = useKhrGlb(src, { extendLoader: registerVehicleExtensions });
    const bundle = useMemo(() => readKolmoBundle(asset), [asset]);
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
            <KolmoAssetBoundary key={src}>
                <LoadedBreakableJunk {...rest} src={src} />
            </KolmoAssetBoundary>
        );
    }
    const { src: _s, ...rest } = props;
    return <MountedBreakableJunk {...rest} />;
}
