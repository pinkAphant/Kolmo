import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { ConvexHullCollider, RigidBody, useRapier, type RapierRigidBody } from "@pinkaphant/react-three-rapier";
import { isLiveRapierBody } from "@khr3/r3f/assembly";
import { useButtonStore } from "@pinkaphant/ecctrl/input";
import { ActorTrait, PilotLink, VehicleTrait, useWorld } from "./ecs/index.ts";
import { typingTarget, useStrictModeDispose } from "./playContext.ts";

const DEFAULT_SUIKA_ORIGIN: [number, number, number] = Object.freeze([0, 2, 0]) as [number, number, number];
const EMPTY_SUIKA_MERGES: SuikaMergeEvent[] = Object.freeze([]) as unknown as SuikaMergeEvent[];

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

export function extractConvexHullVertices(geo: THREE.BufferGeometry, quantizeScale = 2000): Float32Array {
    const pos = geo.getAttribute("position");
    if (!pos) return new Float32Array(0);
    const unique: number[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const k = `${Math.round(x * quantizeScale)},${Math.round(y * quantizeScale)},${Math.round(z * quantizeScale)}`;
        if (!seen.has(k)) {
            seen.add(k);
            unique.push(x, y, z);
        }
    }
    return new Float32Array(unique);
}

function hashSeedUnit(seed: number, salt: number): number {
    let h = ((seed | 0) ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function hashVertexSeed(x: number, y: number, z: number, seed: number): number {
    const qx = Math.round(x * 4096);
    const qy = Math.round(y * 4096);
    const qz = Math.round(z * 4096);
    let h = (seed | 0) ^ Math.imul(qx, 374761393) ^ Math.imul(qy, 668265263) ^ Math.imul(qz, 2147483647);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const _polyVert = new THREE.Vector3();
const _polyDir = new THREE.Vector3();

/**
 * Builds a deterministic, faceted geological boulder / polyhedron geometry in `[1, 1, 1]` SI meters
 * using smooth multi-lobe harmonic facet relief + gentle oblate seating (zero per-vertex heap allocations)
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
    let maxR = 0;

    const p1 = hashSeedUnit(seed, 1) * Math.PI * 2;
    const p2 = hashSeedUnit(seed, 2) * Math.PI * 2;
    const p3 = hashSeedUnit(seed, 3) * Math.PI * 2;
    const ax = 0.94 + hashSeedUnit(seed, 4) * 0.14;
    const ay = 0.86 + hashSeedUnit(seed, 5) * 0.10;
    const az = 0.94 + hashSeedUnit(seed, 6) * 0.14;

    for (let i = 0; i < pos.count; i++) {
        _polyVert.fromBufferAttribute(pos, i);
        _polyDir.copy(_polyVert);
        const len = _polyDir.length();
        if (len > 1e-8) _polyDir.multiplyScalar(1 / len);
        else _polyDir.set(0, 1, 0);

        // Coherent geological facet relief + subtle micro-facet variation (no spiky sea-urchin inversions)
        const lobe =
            0.55 * Math.sin(_polyDir.x * 2.4 + _polyDir.z * 1.9 + p1) +
            0.30 * Math.cos(_polyDir.y * 2.7 - _polyDir.x * 1.7 + p2) +
            0.15 * Math.sin((_polyDir.z - _polyDir.y) * 3.3 + p3);
        const micro = (hashVertexSeed(_polyDir.x, _polyDir.y, _polyDir.z, seed) * 2 - 1) * 0.28;
        const radialScale = 1 + (lobe * 0.72 + micro) * irreg;
        // Slight basal flattening on lower hemisphere so resting boulders sit naturally on terrain
        const baseFlatten = _polyDir.y < -0.45 ? 1 - (-0.45 - _polyDir.y) * 0.18 : 1;

        const vx = _polyDir.x * tierDef.radiusM * radialScale * ax;
        const vy = _polyDir.y * tierDef.radiusM * radialScale * ay * baseFlatten;
        const vz = _polyDir.z * tierDef.radiusM * radialScale * az;
        pos.setXYZ(i, vx, vy, vz);

        const r = Math.hypot(vx, vy, vz);
        if (r > maxR) maxR = r;
        const key = `${Math.round(vx * 10000)},${Math.round(vy * 10000)},${Math.round(vz * 10000)}`;
        if (!seen.has(key)) {
            seen.add(key);
            uniqueVerts.push(vx, vy, vz);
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
    private readonly sortedCache: SuikaBodyEntry[] = [];
    private readonly claimedScratch = new Set<string>();
    private dirty = true;

    constructor(contactPaddingM = 0.045) {
        this.contactPaddingM = Math.max(0.005, contactPaddingM);
    }

    register(entry: SuikaBodyEntry): () => void {
        this.entries.set(entry.id, entry);
        this.dirty = true;
        return () => {
            if (this.entries.get(entry.id) === entry) {
                this.entries.delete(entry.id);
                this.dirty = true;
            }
        };
    }

    unregister(id: string): void {
        if (this.entries.delete(id)) {
            this.dirty = true;
        }
    }

    get size(): number {
        return this.entries.size;
    }

    clear(): void {
        if (this.entries.size > 0) {
            this.entries.clear();
            this.sortedCache.length = 0;
            this.dirty = true;
        }
    }

    step(
        tiers: readonly SuikaTierDefinition[] = DEFAULT_SUIKA_TIERS,
        isBodyLive?: (body: RapierRigidBody) => boolean,
    ): SuikaMergeEvent[] {
        if (this.entries.size < 2 || tiers.length < 2) return EMPTY_SUIKA_MERGES;

        if (this.dirty) {
            this.sortedCache.length = 0;
            this.entries.forEach((entry) => {
                this.sortedCache.push(entry);
            });
            this.sortedCache.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
            this.dirty = false;
        }

        const maxTier = tiers.length - 1;
        const sorted = this.sortedCache;
        const claimed = this.claimedScratch;
        claimed.clear();
        let merges: SuikaMergeEvent[] | null = null;

        for (let i = 0; i < sorted.length; i++) {
            const a = sorted[i]!;
            if (claimed.has(a.id) || a.tier >= maxTier) continue;
            const bodyA = a.getBody();
            if (!bodyA || (isBodyLive && !isBodyLive(bodyA))) continue;
            const tierDef = getSuikaTierDefinition(a.tier, tiers);
            const pa = bodyA.translation();
            const threshold = tierDef.radiusM * 2 + this.contactPaddingM;
            const thresholdSq = threshold * threshold;

            for (let j = i + 1; j < sorted.length; j++) {
                const b = sorted[j]!;
                if (b.tier !== a.tier || claimed.has(b.id)) continue;
                const bodyB = b.getBody();
                if (!bodyB || (isBodyLive && !isBodyLive(bodyB))) continue;

                const pb = bodyB.translation();
                const dx = pb.x - pa.x;
                const dy = pb.y - pa.y;
                const dz = pb.z - pa.z;
                if (dx * dx + dy * dy + dz * dz <= thresholdSq) {
                    claimed.add(a.id);
                    claimed.add(b.id);
                    const va = bodyA.linvel();
                    const vb = bodyB.linvel();
                    if (!merges) merges = [];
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
        return merges ?? EMPTY_SUIKA_MERGES;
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
    position = DEFAULT_SUIKA_ORIGIN,
    linearVelocity,
    seed,
}: SuikaBodyProps): React.JSX.Element {
    const { world: rapierWorld } = useRapier();
    const bodyRef = useRef<RapierRigidBody | null>(null);
    const tierDef = useMemo(() => getSuikaTierDefinition(tier, tiers), [tier, tiers]);
    const poly = useMemo(() => buildSuikaPolyhedronData(tierDef, seed), [tierDef, seed]);
    const hullArgs = useMemo<[Float32Array]>(() => [poly.hullVertices], [poly.hullVertices]);

    const px = position[0];
    const py = position[1];
    const pz = position[2];
    const stablePos = useMemo<[number, number, number]>(() => [px, py, pz], [px, py, pz]);
    const vx = linearVelocity?.[0];
    const vy = linearVelocity?.[1];
    const vz = linearVelocity?.[2];
    const stableVel = useMemo<[number, number, number] | undefined>(
        () => (vx !== undefined && vy !== undefined && vz !== undefined ? [vx, vy, vz] : undefined),
        [vx, vy, vz],
    );

    useStrictModeDispose(poly, (p) => p.geometry.dispose());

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
            position={stablePos}
            linearVelocity={stableVel}
            linearDamping={0.18}
            angularDamping={0.28}
        >
            <ConvexHullCollider
                args={hullArgs}
                mass={tierDef.massKg}
                friction={tierDef.friction ?? 0.72}
                restitution={tierDef.restitution ?? 0.18}
            />
            <mesh geometry={poly.geometry} dispose={null} castShadow receiveShadow>
                <meshStandardMaterial color={tierDef.color} roughness={0.78} metalness={0.16} flatShading />
            </mesh>
        </RigidBody>
    );
}

export interface ActiveSuikaShot {
    readonly id: string;
    readonly tier: number;
    readonly position: [number, number, number];
    readonly linearVelocity: [number, number, number];
    readonly seed: number;
}

export class SuikaCannonStore {
    private shots: readonly ActiveSuikaShot[] = [];
    private readonly listeners = new Set<() => void>();
    private seq = 0;

    readonly subscribe = (fn: () => void): (() => void) => {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    };

    readonly getSnapshot = (): readonly ActiveSuikaShot[] => this.shots;

    spawn(tier: number, position: [number, number, number], linearVelocity: [number, number, number], maxBodies = 36): void {
        const id = `suika_${String(++this.seq).padStart(5, "0")}`;
        const next = [...this.shots, { id, tier, position, linearVelocity, seed: this.seq * 977 + 17 }];
        this.shots = next.length > maxBodies ? next.slice(next.length - maxBodies) : next;
        this.emit();
    }

    applyMerges(merges: readonly SuikaMergeEvent[], maxBodies = 36): void {
        if (merges.length === 0) return;
        const removed = new Set<string>();
        for (let i = 0; i < merges.length; i++) {
            removed.add(merges[i]!.removeIds[0]);
            removed.add(merges[i]!.removeIds[1]);
        }
        const kept = this.shots.filter((s) => !removed.has(s.id));
        for (let i = 0; i < merges.length; i++) {
            const m = merges[i]!;
            const id = `suika_${String(++this.seq).padStart(5, "0")}`;
            kept.push({
                id,
                tier: m.nextTier,
                position: m.position,
                linearVelocity: m.linearVelocity,
                seed: this.seq * 977 + 31,
            });
        }
        this.shots = kept.length > maxBodies ? kept.slice(kept.length - maxBodies) : kept;
        this.emit();
    }

    clear(): void {
        if (this.shots.length === 0) return;
        this.shots = [];
        this.emit();
    }

    private emit(): void {
        for (const fn of this.listeners) fn();
    }
}

export interface SuikaCannonProps {
    readonly tiers?: readonly SuikaTierDefinition[];
    readonly muzzleSpeed?: number;
    readonly muzzleOffsetM?: number;
    readonly maxBodies?: number;
    readonly maxSpawnTier?: number;
    readonly fireKey?: string;
    readonly clickToFire?: boolean;
    readonly onMerge?: (merges: readonly SuikaMergeEvent[]) => void;
}

const _cannonDir = new THREE.Vector3();
const _cannonOrigin = new THREE.Vector3();

/**
 * Declarative 1-tag Suika orb launcher + `SuikaMergeArbiter` runner for `<Game>`:
 * Fires dynamic `SuikaBody` convex polyhedra along the active camera view ray on left-click or `[F]`
 * (inheriting piloted vehicle or actor carrier velocity) and merges colliding matching tiers automatically.
 */
export function SuikaCannon({
    tiers = DEFAULT_SUIKA_TIERS,
    muzzleSpeed = 26,
    muzzleOffsetM = 2.4,
    maxBodies = 48,
    maxSpawnTier = 2,
    fireKey = "KeyF",
    clickToFire = true,
    onMerge,
}: SuikaCannonProps): React.JSX.Element {
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const camera = useThree((s) => s.camera);
    const gl = useThree((s) => s.gl);
    const store = useMemo(() => new SuikaCannonStore(), []);
    const arbiter = useMemo(() => new SuikaMergeArbiter(), []);
    const shots = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const shotCursorRef = useRef(0);

    const fireOrb = useCallback(() => {
        camera.getWorldDirection(_cannonDir);
        if (_cannonDir.lengthSq() < 1e-6) _cannonDir.set(0, 0, -1);
        else _cannonDir.normalize();

        let carrierVx = 0;
        let carrierVy = 0;
        let carrierVz = 0;
        const actorEnt = world.queryFirst(ActorTrait);
        const piloted = actorEnt?.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
        const carrierBody = piloted?.isAlive()
            ? piloted.get(VehicleTrait)?.handle?.body ?? null
            : actorEnt?.isAlive()
              ? actorEnt.get(ActorTrait)?.handle?.body ?? null
              : null;
        if (carrierBody && isLiveRapierBody(rapierWorld, carrierBody)) {
            const lv = carrierBody.linvel();
            carrierVx = lv.x;
            carrierVy = lv.y;
            carrierVz = lv.z;
        }

        camera.getWorldPosition(_cannonOrigin).addScaledVector(_cannonDir, muzzleOffsetM);
        const tierCap = Math.max(0, Math.min(tiers.length - 1, maxSpawnTier));
        const tier = shotCursorRef.current++ % (tierCap + 1);
        store.spawn(
            tier,
            [_cannonOrigin.x, _cannonOrigin.y, _cannonOrigin.z],
            [
                carrierVx + _cannonDir.x * muzzleSpeed,
                carrierVy + _cannonDir.y * muzzleSpeed,
                carrierVz + _cannonDir.z * muzzleSpeed,
            ],
            maxBodies,
        );
    }, [camera, world, rapierWorld, muzzleOffsetM, muzzleSpeed, maxBodies, maxSpawnTier, tiers.length, store]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent): void => {
            if (e.code === fireKey && !e.repeat && !typingTarget()) {
                fireOrb();
            }
        };
        const onPointerDown = (e: PointerEvent): void => {
            if (!clickToFire || e.pointerType === "touch" || e.button !== 0 || typingTarget()) return;
            fireOrb();
        };
        let prevTouchFire = Boolean(useButtonStore.getState().buttons.fire);
        const unsubFire = useButtonStore.subscribe((st) => {
            const next = Boolean(st.buttons.fire);
            if (next && !prevTouchFire) fireOrb();
            prevTouchFire = next;
        });
        const dom = gl.domElement;
        window.addEventListener("keydown", onKeyDown);
        dom.addEventListener("pointerdown", onPointerDown);
        return () => {
            unsubFire();
            window.removeEventListener("keydown", onKeyDown);
            dom.removeEventListener("pointerdown", onPointerDown);
        };
    }, [gl, fireKey, clickToFire, fireOrb]);

    const isBodyLive = useCallback((b: RapierRigidBody) => isLiveRapierBody(rapierWorld, b), [rapierWorld]);

    useFrame(() => {
        const merges = arbiter.step(tiers, isBodyLive);
        if (merges.length > 0) {
            store.applyMerges(merges, maxBodies);
            onMerge?.(merges);
        }
    });

    return (
        <>
            {shots.map((s) => (
                <SuikaBody
                    key={s.id}
                    id={s.id}
                    tier={s.tier}
                    tiers={tiers}
                    arbiter={arbiter}
                    position={s.position}
                    linearVelocity={s.linearVelocity}
                    seed={s.seed}
                />
            ))}
        </>
    );
}
