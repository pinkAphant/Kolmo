import React, { useCallback, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { ConvexHullCollider, RigidBody, useRapier, type RapierRigidBody } from "@react-three/rapier";
import { isLiveRapierBody } from "@khr3/core";

export interface SuikaTierDefinition {
    readonly tier: number;
    readonly label: string;
    readonly radiusM: number;
    readonly massKg: number;
    readonly color: string;
    readonly detail?: number;
    readonly irregularity?: number;
    readonly restitution?: number;
    readonly friction?: number;
}

export const ASTEROID_SUIKA_TIERS: readonly SuikaTierDefinition[] = Object.freeze([
    { tier: 0, label: "Chondrite Pebble", radiusM: 0.16, massKg: 4.5, color: "#64748b", detail: 0, irregularity: 0.16, restitution: 0.24, friction: 0.68 },
    { tier: 1, label: "Basalt Cobble", radiusM: 0.24, massKg: 14.0, color: "#475569", detail: 0, irregularity: 0.15, restitution: 0.22, friction: 0.70 },
    { tier: 2, label: "Olivine Shard", radiusM: 0.34, massKg: 38.0, color: "#4d7c5b", detail: 1, irregularity: 0.14, restitution: 0.20, friction: 0.72 },
    { tier: 3, label: "Nickel-Iron Nodule", radiusM: 0.46, massKg: 96.0, color: "#78716c", detail: 1, irregularity: 0.13, restitution: 0.18, friction: 0.74 },
    { tier: 4, label: "Pyroxene Boulder", radiusM: 0.60, massKg: 210.0, color: "#9a6b4c", detail: 1, irregularity: 0.12, restitution: 0.16, friction: 0.76 },
    { tier: 5, label: "Cobalt Megalith", radiusM: 0.78, massKg: 460.0, color: "#3b6b9c", detail: 1, irregularity: 0.11, restitution: 0.15, friction: 0.78 },
    { tier: 6, label: "Siderite Core", radiusM: 0.98, massKg: 920.0, color: "#b47b38", detail: 2, irregularity: 0.10, restitution: 0.14, friction: 0.80 },
    { tier: 7, label: "Planetesimal", radiusM: 1.22, massKg: 1780.0, color: "#a85542", detail: 2, irregularity: 0.09, restitution: 0.12, friction: 0.82 },
    { tier: 8, label: "Protoplanet", radiusM: 1.50, massKg: 3300.0, color: "#38bdf8", detail: 2, irregularity: 0.08, restitution: 0.10, friction: 0.84 },
]);

export const DEFAULT_SUIKA_TIERS = ASTEROID_SUIKA_TIERS;

export function getSuikaTierDefinition(
    tier: number,
    tiers: readonly SuikaTierDefinition[] = DEFAULT_SUIKA_TIERS,
): SuikaTierDefinition {
    if (tiers.length === 0) {
        throw new Error("getSuikaTierDefinition requires a non-empty tier table");
    }
    const clamped = Math.max(0, Math.min(tiers.length - 1, Math.floor(tier)));
    return tiers[clamped]!;
}

export interface SuikaPolyhedronData {
    readonly geometry: THREE.BufferGeometry;
    readonly hullVertices: Float32Array;
    readonly boundingRadiusM: number;
}

function hashVertexSeed(x: number, y: number, z: number, seed: number): number {
    const qx = Math.round(x * 4096);
    const qy = Math.round(y * 4096);
    const qz = Math.round(z * 4096);
    let h = (seed | 0) ^ Math.imul(qx, 374761393) ^ Math.imul(qy, 668265263) ^ Math.imul(qz, 2147483647);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * Builds a deterministic, low-poly faceted icosahedral rock/fruit geometry in `[1, 1, 1]` SI metres
 * alongside deduplicated `Float32Array` convex-hull vertices for Rapier `<ConvexHullCollider>`.
 */
export function buildSuikaPolyhedronData(
    tierDef: SuikaTierDefinition,
    seed = tierDef.tier * 977 + 13,
): SuikaPolyhedronData {
    const detail = Math.max(0, Math.min(2, tierDef.detail ?? 1));
    const irreg = Math.max(0, Math.min(0.32, tierDef.irregularity ?? 0.12));
    const geo = new THREE.IcosahedronGeometry(tierDef.radiusM, detail);
    const pos = geo.getAttribute("position");
    const uniqueVerts: number[] = [];
    const seen = new Set<string>();
    const v = new THREE.Vector3();
    let maxR = 0;

    for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        const dir = v.clone().normalize();
        const jitter = 1 + (hashVertexSeed(dir.x, dir.y, dir.z, seed) * 2 - 1) * irreg;
        v.copy(dir).multiplyScalar(tierDef.radiusM * jitter);
        pos.setXYZ(i, v.x, v.y, v.z);
        const r = v.length();
        if (r > maxR) maxR = r;
        const key = `${Math.round(v.x * 10000)},${Math.round(v.y * 10000)},${Math.round(v.z * 10000)}`;
        if (!seen.has(key)) {
            seen.add(key);
            uniqueVerts.push(v.x, v.y, v.z);
        }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    return {
        geometry: geo,
        hullVertices: new Float32Array(uniqueVerts),
        boundingRadiusM: maxR > 0 ? maxR : tierDef.radiusM,
    };
}

export interface SuikaBodyEntry {
    readonly id: string;
    readonly tier: number;
    readonly getBody: () => RapierRigidBody | null;
}

export interface SuikaMergeEvent {
    readonly removeIds: readonly [string, string];
    readonly nextTier: number;
    readonly position: [number, number, number];
    readonly linearVelocity: [number, number, number];
}

/**
 * Deterministic pairwise Suika merge solver (`useFrame` / physics-step friendly, zero allocations when idle).
 * Evaluates registered bodies sorted lexicographically by `id` so 3-body simultaneous contacts merge
 * cleanly into a single `nextTier` body + 1 untouched survivor without double-claiming any body.
 */
export class SuikaMergeArbiter {
    private readonly entries = new Map<string, SuikaBodyEntry>();
    private readonly contactPaddingM: number;

    constructor(contactPaddingM = 0.045) {
        this.contactPaddingM = Math.max(0.005, contactPaddingM);
    }

    register(entry: SuikaBodyEntry): () => void {
        this.entries.set(entry.id, entry);
        return () => {
            if (this.entries.get(entry.id) === entry) {
                this.entries.delete(entry.id);
            }
        };
    }

    unregister(id: string): void {
        this.entries.delete(id);
    }

    get size(): number {
        return this.entries.size;
    }

    clear(): void {
        this.entries.clear();
    }

    step(
        tiers: readonly SuikaTierDefinition[] = DEFAULT_SUIKA_TIERS,
        isBodyLive?: (body: RapierRigidBody) => boolean,
    ): SuikaMergeEvent[] {
        if (this.entries.size < 2 || tiers.length < 2) return [];

        const maxTier = tiers.length - 1;
        const sorted = Array.from(this.entries.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const claimed = new Set<string>();
        const merges: SuikaMergeEvent[] = [];

        for (let i = 0; i < sorted.length; i++) {
            const a = sorted[i]!;
            if (claimed.has(a.id) || a.tier >= maxTier) continue;
            const bodyA = a.getBody();
            if (!bodyA || (isBodyLive && !isBodyLive(bodyA))) continue;
            const tierDef = getSuikaTierDefinition(a.tier, tiers);
            const pa = bodyA.translation();

            for (let j = i + 1; j < sorted.length; j++) {
                const b = sorted[j]!;
                if (b.tier !== a.tier || claimed.has(b.id)) continue;
                const bodyB = b.getBody();
                if (!bodyB || (isBodyLive && !isBodyLive(bodyB))) continue;

                const pb = bodyB.translation();
                const dx = pb.x - pa.x;
                const dy = pb.y - pa.y;
                const dz = pb.z - pa.z;
                const threshold = tierDef.radiusM * 2 + this.contactPaddingM;
                if (dx * dx + dy * dy + dz * dz <= threshold * threshold) {
                    claimed.add(a.id);
                    claimed.add(b.id);
                    const va = bodyA.linvel();
                    const vb = bodyB.linvel();
                    merges.push({
                        removeIds: [a.id, b.id],
                        nextTier: a.tier + 1,
                        position: [(pa.x + pb.x) * 0.5, (pa.y + pb.y) * 0.5 + 0.04, (pa.z + pb.z) * 0.5],
                        linearVelocity: [(va.x + vb.x) * 0.5, Math.max(0.4, (va.y + vb.y) * 0.5), (va.z + vb.z) * 0.5],
                    });
                    break;
                }
            }
        }
        return merges;
    }
}

export interface SuikaBodyProps {
    readonly id: string;
    readonly tier: number;
    readonly tiers?: readonly SuikaTierDefinition[];
    readonly arbiter?: SuikaMergeArbiter;
    readonly position?: [number, number, number];
    readonly linearVelocity?: [number, number, number];
    readonly seed?: number;
}

export function SuikaBody({
    id,
    tier,
    tiers = DEFAULT_SUIKA_TIERS,
    arbiter,
    position = [0, 2, 0],
    linearVelocity,
    seed,
}: SuikaBodyProps): React.JSX.Element {
    const { world: rapierWorld } = useRapier();
    const bodyRef = useRef<RapierRigidBody | null>(null);
    const tierDef = useMemo(() => getSuikaTierDefinition(tier, tiers), [tier, tiers]);
    const poly = useMemo(() => buildSuikaPolyhedronData(tierDef, seed), [tierDef, seed]);

    useEffect(() => () => poly.geometry.dispose(), [poly]);

    const getLiveBody = useCallback((): RapierRigidBody | null => {
        const b = bodyRef.current;
        return b && isLiveRapierBody(rapierWorld, b) ? b : null;
    }, [rapierWorld]);

    useEffect(() => {
        if (!arbiter) return;
        return arbiter.register({ id, tier: tierDef.tier, getBody: getLiveBody });
    }, [arbiter, id, tierDef.tier, getLiveBody]);

    return (
        <RigidBody
            ref={bodyRef}
            type="dynamic"
            colliders={false}
            ccd
            position={position}
            linearVelocity={linearVelocity}
            linearDamping={0.18}
            angularDamping={0.28}
        >
            <ConvexHullCollider
                args={[poly.hullVertices]}
                mass={tierDef.massKg}
                friction={tierDef.friction ?? 0.72}
                restitution={tierDef.restitution ?? 0.18}
            />
            <mesh geometry={poly.geometry} castShadow receiveShadow>
                <meshStandardMaterial color={tierDef.color} roughness={0.78} metalness={0.16} flatShading />
            </mesh>
        </RigidBody>
    );
}
