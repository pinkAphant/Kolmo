import { getStore, type Entity, type World } from "koota";
import {
    ActorTrait,
    AssemblyTrait,
    PilotLink,
    PilotedTag,
    TransformTrait,
    VehicleTrait,
    actorSimQuery,
    assemblySimQuery,
    vehicleSimQuery,
} from "./ecs/index.ts";

const ENTITY_ID_MASK = (1 << 20) - 1;

export type RadarBlipKind = 0 | 1 | 2 | 3;
export const RADAR_BLIP_SELF: RadarBlipKind = 0;
export const RADAR_BLIP_VEHICLE: RadarBlipKind = 1;
export const RADAR_BLIP_PROP_DYNAMIC: RadarBlipKind = 2;
export const RADAR_BLIP_PROP_FIXED: RadarBlipKind = 3;

export interface RadarRoadSpec {
    readonly id?: string;
    readonly halfWidth: number;
    /** Flat `[x0, z0, x1, z1, ...]` carriageway centerline in world metres. */
    readonly points: readonly number[];
    readonly closed?: boolean;
}

export interface RadarFootprintSpec {
    readonly x: number;
    readonly z: number;
    readonly halfX: number;
    readonly halfZ: number;
    /** Yaw in radians about `+Y` (`0` faces `+Z`, positive turns `+Z` toward `+X`). */
    readonly yaw: number;
}

export interface RadarSpec {
    /** World radius in metres mapped to `r = 1` on the radar disc (`default: 96`). */
    readonly range?: number;
    /** Rotate disc with active pilot heading (`true`, default) or lock `+Z` up (`false`). */
    readonly headingUp?: boolean;
    /** Include dynamic and fixed `<Prop>` assemblies (`default: true`). */
    readonly showProps?: boolean;
    /** Maximum entity blips sampled per frame (`default: 256`). */
    readonly maxBlips?: number;
    /** Static road splines projected onto the radar disc. */
    readonly roads?: readonly RadarRoadSpec[];
    /** Static C12 foundation footprints projected onto the radar disc. */
    readonly footprints?: readonly RadarFootprintSpec[];
}

export interface RadarSpecJSON {
    readonly range: number;
    readonly headingUp: boolean;
    readonly showProps: boolean;
    readonly maxBlips: number;
    readonly roads: RadarRoadSpec[];
    readonly footprints: RadarFootprintSpec[];
}

export interface RadarSplineSource {
    readonly halfWidth: number;
    readonly length: number;
    readonly closed?: boolean;
    readonly samples?: readonly { readonly pos: readonly [number, number, number] }[];
    at(s: number): { readonly pos: readonly [number, number, number] };
}

/**
 * Extracts a JSON-serializable `RadarRoadSpec` polyline from any `@khr3/roads` `Road` or structural spline.
 */
export function radarRoadFromSpline(
    road: RadarSplineSource,
    options: { readonly id?: string; readonly maxStep?: number } = {},
): RadarRoadSpec {
    const step = Math.max(1, options.maxStep ?? 6);
    const pts: number[] = [];
    if (road.samples && road.samples.length >= 2) {
        let lastX = Number.NaN;
        let lastZ = Number.NaN;
        const minSq = step * step * 0.85;
        for (let i = 0; i < road.samples.length; i++) {
            const p = road.samples[i]!.pos;
            const isEnd = i === 0 || i === road.samples.length - 1;
            const dx = p[0] - lastX;
            const dz = p[2] - lastZ;
            if (isEnd || Number.isNaN(lastX) || dx * dx + dz * dz >= minSq) {
                pts.push(p[0], p[2]);
                lastX = p[0];
                lastZ = p[2];
            }
        }
    }
    else {
        const count = Math.max(2, Math.ceil(road.length / step));
        for (let i = 0; i <= count; i++) {
            const p = road.at((i / count) * road.length).pos;
            pts.push(p[0], p[2]);
        }
    }
    return {
        ...(options.id !== undefined ? { id: options.id } : {}),
        halfWidth: road.halfWidth,
        closed: Boolean(road.closed),
        points: pts,
    };
}

/**
 * Extracts JSON-serializable foundation footprints from `@khr3/c12` `instanceBatches` (`FoundationSquare`, `FoundationTriangle`).
 */
export function radarFootprintsFromBatches(
    batches: readonly { readonly kind: string; readonly count: number; readonly matrices: Float32Array }[],
    moduleMetres = 3,
): RadarFootprintSpec[] {
    const out: RadarFootprintSpec[] = [];
    const half = moduleMetres * 0.5;
    for (const batch of batches) {
        if (batch.kind !== "FoundationSquare" && batch.kind !== "FoundationTriangle")
            continue;
        const h = batch.kind === "FoundationTriangle" ? half * 0.8660254037844386 : half;
        const m = batch.matrices;
        for (let i = 0; i < batch.count; i++) {
            const o = i * 16;
            out.push({
                x: m[o + 12]!,
                z: m[o + 14]!,
                halfX: h,
                halfZ: h,
                yaw: Math.atan2(m[o + 8]!, m[o + 10]!),
            });
        }
    }
    return out;
}

function quatHeadingRad(qx: number, qy: number, qz: number, qw: number): number {
    // Rotate +Z = (0, 0, 1) by unit quaternion (qx, qy, qz, qw) and project onto horizontal XZ plane.
    const fx = 2 * (qx * qz + qw * qy);
    const fz = 1 - 2 * (qx * qx + qy * qy);
    if (fx * fx + fz * fz < 1e-10)
        return 0;
    return Math.atan2(fx, fz);
}

function wrapAngle(rad: number): number {
    let a = (rad + Math.PI) % (Math.PI * 2);
    if (a < 0)
        a += Math.PI * 2;
    return a - Math.PI;
}

/**
 * Headless, zero-allocation radar sampler over Koota's `TransformTrait` SoA store, road splines, and C12 footprints.
 *
 * Frame convention (matching `@khr3/core`, `@khr3/roads`, and `@khr3/c12`):
 * - Right-handed SI metres (`+Y` up, `+Z` forward at `yaw = 0`, `+X` left, `-X` right).
 * - Output radar disc coordinates `(u, v)` have `u` pointing screen-right and `v` pointing screen-up in `[-1, 1]`.
 */
export class KolmoRadar {
    range = 96;
    headingUp = true;
    showProps = true;
    readonly maxBlips: number;

    originX = 0;
    originZ = 0;
    headingRad = 0;

    blipCount = 0;
    readonly blipKinds: Uint8Array;
    readonly blipU: Float32Array;
    readonly blipV: Float32Array;
    readonly blipYaw: Float32Array;

    roadSegmentCount = 0;
    /** Packed `[u0, v0, u1, v1, halfWidthNorm]` per visible road segment. */
    roadSegments: Float32Array;

    footprintCount = 0;
    /** Packed `[u, v, halfUNorm, halfVNorm, relYaw]` per visible C12 foundation footprint. */
    footprintQuads: Float32Array;

    private roads: RadarRoadSpec[] = [];
    private footprints: RadarFootprintSpec[] = [];

    constructor(spec: RadarSpec = {}) {
        const cap = Math.max(8, Math.trunc(spec.maxBlips ?? 256));
        this.maxBlips = cap;
        this.blipKinds = new Uint8Array(cap);
        this.blipU = new Float32Array(cap);
        this.blipV = new Float32Array(cap);
        this.blipYaw = new Float32Array(cap);
        this.roadSegments = new Float32Array(256 * 5);
        this.footprintQuads = new Float32Array(256 * 5);
        this.setSpec(spec);
    }

    setSpec(spec: RadarSpec): void {
        const r = spec.range ?? 96;
        this.range = Number.isFinite(r) && r > 1 ? r : 96;
        this.headingUp = spec.headingUp ?? true;
        this.showProps = spec.showProps ?? true;
        this.roads = spec.roads
            ? spec.roads.map((rd) => ({
                ...(rd.id !== undefined ? { id: rd.id } : {}),
                halfWidth: rd.halfWidth,
                closed: Boolean(rd.closed),
                points: [...rd.points],
            }))
            : [];
        this.footprints = spec.footprints ? spec.footprints.map((fp) => ({ ...fp })) : [];

        let totalSegs = 0;
        for (const rd of this.roads) {
            const nPts = Math.floor(rd.points.length / 2);
            if (nPts >= 2)
                totalSegs += rd.closed ? nPts : nPts - 1;
        }
        if (totalSegs * 5 > this.roadSegments.length)
            this.roadSegments = new Float32Array(Math.max(256, totalSegs) * 5);
        if (this.footprints.length * 5 > this.footprintQuads.length)
            this.footprintQuads = new Float32Array(Math.max(256, this.footprints.length) * 5);
    }

    toJSON(): RadarSpecJSON {
        return {
            range: this.range,
            headingUp: this.headingUp,
            showProps: this.showProps,
            maxBlips: this.maxBlips,
            roads: this.roads.map((rd) => ({
                ...(rd.id !== undefined ? { id: rd.id } : {}),
                halfWidth: rd.halfWidth,
                closed: Boolean(rd.closed),
                points: [...rd.points],
            })),
            footprints: this.footprints.map((fp) => ({ ...fp })),
        };
    }

    static fromJSON(input: string | RadarSpec): KolmoRadar {
        const parsed = typeof input === "string" ? (JSON.parse(input) as RadarSpec) : input;
        return new KolmoRadar(parsed);
    }

    private pushBlip(kind: RadarBlipKind, u: number, v: number, relYaw: number): void {
        if (this.blipCount >= this.maxBlips)
            return;
        const idx = this.blipCount++;
        this.blipKinds[idx] = kind;
        this.blipU[idx] = u;
        this.blipV[idx] = v;
        this.blipYaw[idx] = relYaw;
    }

    /**
     * Samples `world` in place with zero heap allocations.
     */
    sample(world: World): this {
        this.blipCount = 0;
        this.roadSegmentCount = 0;
        this.footprintCount = 0;

        const actorEntities = world.query(actorSimQuery);
        const vehicles = world.query(vehicleSimQuery);
        const assemblies = this.showProps ? world.query(assemblySimQuery) : [];
        const hasAnyTransformEntity = actorEntities.length > 0 || vehicles.length > 0 || assemblies.length > 0;
        const xf = hasAnyTransformEntity ? getStore(world, TransformTrait) : null;

        const actorEnt: Entity | undefined = actorEntities[0];
        const pilotedEnt = actorEnt && world.has(actorEnt) ? actorEnt.targetFor(PilotLink) : undefined;
        const centerEnt = pilotedEnt && world.has(pilotedEnt) && pilotedEnt.has(TransformTrait)
            ? pilotedEnt
            : (actorEnt && world.has(actorEnt) && actorEnt.has(TransformTrait) ? actorEnt : undefined);

        if (centerEnt !== undefined && xf) {
            const cid = (centerEnt as unknown as number) & ENTITY_ID_MASK;
            this.originX = xf.x[cid] ?? 0;
            this.originZ = xf.z[cid] ?? 0;
            this.headingRad = quatHeadingRad(
                xf.qx[cid] ?? 0,
                xf.qy[cid] ?? 0,
                xf.qz[cid] ?? 0,
                xf.qw[cid] ?? 1,
            );
        }

        const basisYaw = this.headingUp ? this.headingRad : 0;
        const sinPsi = Math.sin(basisYaw);
        const cosPsi = Math.cos(basisYaw);
        // Right-handed (+Y up, +Z forward): right = forward x up = (-cos(psi), 0, sin(psi)).
        const rx = -cosPsi;
        const rz = sinPsi;
        const fx = sinPsi;
        const fz = cosPsi;
        const invRange = 1 / this.range;

        if (centerEnt !== undefined) {
            this.pushBlip(RADAR_BLIP_SELF, 0, 0, wrapAngle(this.headingRad - basisYaw));
        }

        if (xf) {
            for (let i = 0; i < vehicles.length; i++) {
                const ent = vehicles[i]!;
                if (ent === centerEnt || ent.has(PilotedTag))
                    continue;
                const eid = (ent as unknown as number) & ENTITY_ID_MASK;
                const dx = (xf.x[eid] ?? 0) - this.originX;
                const dz = (xf.z[eid] ?? 0) - this.originZ;
                const u = (dx * rx + dz * rz) * invRange;
                const v = (dx * fx + dz * fz) * invRange;
                if (u * u + v * v > 1)
                    continue;
                const yaw = quatHeadingRad(xf.qx[eid] ?? 0, xf.qy[eid] ?? 0, xf.qz[eid] ?? 0, xf.qw[eid] ?? 1);
                this.pushBlip(RADAR_BLIP_VEHICLE, u, v, wrapAngle(yaw - basisYaw));
            }

            if (this.showProps) {
                for (let i = 0; i < assemblies.length; i++) {
                    const ent = assemblies[i]!;
                    const eid = (ent as unknown as number) & ENTITY_ID_MASK;
                    const dx = (xf.x[eid] ?? 0) - this.originX;
                    const dz = (xf.z[eid] ?? 0) - this.originZ;
                    const u = (dx * rx + dz * rz) * invRange;
                    const v = (dx * fx + dz * fz) * invRange;
                    if (u * u + v * v > 1)
                        continue;
                    const a = ent.get(AssemblyTrait);
                    const kind = a?.fixed ? RADAR_BLIP_PROP_FIXED : RADAR_BLIP_PROP_DYNAMIC;
                    const yaw = quatHeadingRad(xf.qx[eid] ?? 0, xf.qy[eid] ?? 0, xf.qz[eid] ?? 0, xf.qw[eid] ?? 1);
                    this.pushBlip(kind, u, v, wrapAngle(yaw - basisYaw));
                }
            }
        }

        const segOut = this.roadSegments;
        for (let rIdx = 0; rIdx < this.roads.length; rIdx++) {
            const rd = this.roads[rIdx]!;
            const pts = rd.points;
            const nPts = Math.floor(pts.length / 2);
            if (nPts < 2)
                continue;
            const hwNorm = rd.halfWidth * invRange;
            const segCount = rd.closed ? nPts : nPts - 1;
            for (let s = 0; s < segCount; s++) {
                const i0 = s * 2;
                const i1 = ((s + 1) % nPts) * 2;
                const dx0 = pts[i0]! - this.originX;
                const dz0 = pts[i0 + 1]! - this.originZ;
                const dx1 = pts[i1]! - this.originX;
                const dz1 = pts[i1 + 1]! - this.originZ;
                const u0 = (dx0 * rx + dz0 * rz) * invRange;
                const v0 = (dx0 * fx + dz0 * fz) * invRange;
                const u1 = (dx1 * rx + dz1 * rz) * invRange;
                const v1 = (dx1 * fx + dz1 * fz) * invRange;
                if (
                    (u0 < -1.35 && u1 < -1.35) ||
                    (u0 > 1.35 && u1 > 1.35) ||
                    (v0 < -1.35 && v1 < -1.35) ||
                    (v0 > 1.35 && v1 > 1.35)
                ) {
                    continue;
                }
                const base = this.roadSegmentCount * 5;
                if (base + 5 > segOut.length)
                    break;
                segOut[base] = u0;
                segOut[base + 1] = v0;
                segOut[base + 2] = u1;
                segOut[base + 3] = v1;
                segOut[base + 4] = hwNorm;
                this.roadSegmentCount += 1;
            }
        }

        const fpOut = this.footprintQuads;
        for (let i = 0; i < this.footprints.length; i++) {
            const fp = this.footprints[i]!;
            const dx = fp.x - this.originX;
            const dz = fp.z - this.originZ;
            const u = (dx * rx + dz * rz) * invRange;
            const v = (dx * fx + dz * fz) * invRange;
            if (u * u + v * v > 1.35 * 1.35)
                continue;
            const base = this.footprintCount * 5;
            if (base + 5 > fpOut.length)
                break;
            fpOut[base] = u;
            fpOut[base + 1] = v;
            fpOut[base + 2] = fp.halfX * invRange;
            fpOut[base + 3] = fp.halfZ * invRange;
            fpOut[base + 4] = wrapAngle(fp.yaw - basisYaw);
            this.footprintCount += 1;
        }

        return this;
    }
}
