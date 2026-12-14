import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type RAPIER from "@dimforge/rapier3d-compat";
import { createQuery, unpackEntity, type Entity, type World } from "koota";
import { ensureHeadlessFileReader, isLiveRapierBody } from "@khr3/core";
import {
    ActorTrait,
    AssemblyTrait,
    TransformTrait,
    VehicleTrait,
    VelocityTrait,
} from "../ecs/index.ts";

/**
 * Sanitizes an identifier so `THREE.PropertyBinding.parseTrackName` never splits on `.`, `:`, `/`, or `[...]`.
 */
export function sanitizeTrackNodeName(rawId: string): string {
    const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return cleaned.length > 0 ? cleaned : "entity";
}

const kinematicsQuery = createQuery(TransformTrait, VelocityTrait);
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _zeroVec = { x: 0, y: 0, z: 0 };
const _scrubPos = { x: 0, y: 0, z: 0 };
const _scrubQuat = { x: 0, y: 0, z: 0, w: 1 };
const _scrubVel = { x: 0, y: 0, z: 0 };

interface EntityTrackBuffer {
    readonly nodeName: string;
    hasPosition: boolean;
    hasRotation: boolean;
    times: Float32Array;
    positions: Float32Array;
    quaternions: Float32Array;
    length: number;
}

function resolveEntityNodeName(ent: Entity): string {
    if (ent.has(VehicleTrait)) {
        return sanitizeTrackNodeName(ent.get(VehicleTrait)?.id || `vehicle_${unpackEntity(ent).entityId}`);
    }
    if (ent.has(ActorTrait)) {
        return sanitizeTrackNodeName(ent.get(ActorTrait)?.id || `actor_${unpackEntity(ent).entityId}`);
    }
    if (ent.has(AssemblyTrait)) {
        const a = ent.get(AssemblyTrait);
        if (a?.fixed)
            return "";
        return sanitizeTrackNodeName(a?.id || `assembly_${unpackEntity(ent).entityId}`);
    }
    return `entity_${unpackEntity(ent).entityId}`;
}

function findUpperBoundFrame(times: Float32Array, len: number, t: number): number {
    let lo = 0;
    let hi = len - 1;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (times[mid] < t)
            lo = mid + 1;
        else
            hi = mid;
    }
    return lo;
}

/**
 * Khronos glTF 2.0 scene replay recorder (`THREE.AnimationClip`) and live Rapier/Koota scrubber.
 */
export class KolmoSceneReplay {
    private readonly tracks = new Map<string, EntityTrackBuffer>();
    private readonly entityKeys = new Map<Entity, string>();
    private readonly keyOwners = new Map<string, Entity>();
    private readonly initialCapacity: number;
    private readonly maxFrames: number;
    private maxTime = 0;
    private lastCaptureTime = -1;

    constructor(initialCapacityFrames = 1800, maxFrames = 18_000) {
        this.maxFrames = Math.max(16, Math.floor(maxFrames));
        this.initialCapacity = Math.min(Math.max(16, Math.floor(initialCapacityFrames)), this.maxFrames);
    }

    get durationSec(): number {
        return this.maxTime;
    }

    get trackNames(): string[] {
        return [...this.tracks.keys()];
    }

    clear(): void {
        this.tracks.clear();
        this.entityKeys.clear();
        this.keyOwners.clear();
        this.maxTime = 0;
        this.lastCaptureTime = -1;
    }

    /** Stable per-entity track key; distinct entities never share a track even with equal or colliding ids. */
    private keyFor(ent: Entity, create: boolean): string {
        const known = this.entityKeys.get(ent);
        if (known !== undefined)
            return known;
        const base = resolveEntityNodeName(ent);
        if (!base)
            return "";
        if (!create)
            return this.tracks.has(base) && !this.keyOwners.has(base) ? base : "";
        let key = base;
        if (this.keyOwners.has(key))
            key = `${base}_${unpackEntity(ent).entityId}`;
        let n = 1;
        while (this.keyOwners.has(key))
            key = `${base}_${unpackEntity(ent).entityId}_${n++}`;
        this.entityKeys.set(ent, key);
        this.keyOwners.set(key, ent);
        return key;
    }

    private pruneDeadEntities(): void {
        for (const [ent, key] of this.entityKeys) {
            if (!ent.isAlive()) {
                this.entityKeys.delete(ent);
                if (this.keyOwners.get(key) === ent) {
                    this.keyOwners.delete(key);
                }
            }
        }
    }

    private ensureTrack(nodeName: string): EntityTrackBuffer {
        let tr = this.tracks.get(nodeName);
        if (!tr) {
            const cap = this.initialCapacity;
            tr = {
                nodeName,
                times: new Float32Array(cap),
                positions: new Float32Array(cap * 3),
                quaternions: new Float32Array(cap * 4),
                length: 0,
                hasPosition: true,
                hasRotation: true,
            };
            this.tracks.set(nodeName, tr);
        }
        if (tr.length >= tr.times.length && tr.times.length < this.maxFrames) {
            const nextCap = Math.min(this.maxFrames, tr.times.length * 2);
            const nextT = new Float32Array(nextCap);
            nextT.set(tr.times);
            tr.times = nextT;

            const nextP = new Float32Array(nextCap * 3);
            nextP.set(tr.positions);
            tr.positions = nextP;

            const nextQ = new Float32Array(nextCap * 4);
            nextQ.set(tr.quaternions);
            tr.quaternions = nextQ;
        }
        return tr;
    }

    /**
     * Captures all dynamic Koota `(TransformTrait, VelocityTrait)` entities at `timeSec` (`>= 0`).
     * Time must be non-decreasing; a sample older than the latest capture is ignored (call `clear()` to restart).
     * Re-capturing the same time overwrites that frame.
     */
    captureWorld(world: World, timeSec: number): void {
        if (!(timeSec >= 0) || !Number.isFinite(timeSec))
            return;
        if (timeSec < this.lastCaptureTime)
            return;
        this.lastCaptureTime = timeSec;
        if (timeSec > this.maxTime)
            this.maxTime = timeSec;

        world.query(kinematicsQuery).useStores(([xf], entities) => {
            if (this.entityKeys.size > entities.length) {
                this.pruneDeadEntities();
            }
            for (let i = 0; i < entities.length; i++) {
                const ent = entities[i] as Entity;
                const nodeName = this.keyFor(ent, true);
                if (!nodeName)
                    continue;
                const { entityId } = unpackEntity(ent);
                const tr = this.ensureTrack(nodeName);
                let f: number;
                if (tr.length > 0 && timeSec <= tr.times[tr.length - 1]) {
                    f = tr.length - 1;
                } else if (tr.length >= this.maxFrames) {
                    // Sliding cap: shift left by 1 frame to retain the latest maxFrames samples
                    tr.times.copyWithin(0, 1, tr.length);
                    tr.positions.copyWithin(0, 3, tr.length * 3);
                    tr.quaternions.copyWithin(0, 4, tr.length * 4);
                    f = tr.length - 1;
                } else {
                    f = tr.length++;
                }
                tr.times[f] = timeSec;
                tr.positions[f * 3 + 0] = xf.x[entityId];
                tr.positions[f * 3 + 1] = xf.y[entityId];
                tr.positions[f * 3 + 2] = xf.z[entityId];
                tr.quaternions[f * 4 + 0] = xf.qx[entityId];
                tr.quaternions[f * 4 + 1] = xf.qy[entityId];
                tr.quaternions[f * 4 + 2] = xf.qz[entityId];
                tr.quaternions[f * 4 + 3] = xf.qw[entityId];
            }
        });
    }

    sampleNodeAt(
        nodeName: string,
        timeSec: number,
        posOut: { x: number; y: number; z: number },
        quatOut: { x: number; y: number; z: number; w: number },
        velOut?: { x: number; y: number; z: number },
    ): boolean {
        const tr = this.tracks.get(nodeName) ?? this.tracks.get(sanitizeTrackNodeName(nodeName));
        if (!tr || tr.length === 0)
            return false;

        const len = tr.length;
        if (len === 1 || timeSec <= tr.times[0]) {
            posOut.x = tr.positions[0];
            posOut.y = tr.positions[1];
            posOut.z = tr.positions[2];
            quatOut.x = tr.quaternions[0];
            quatOut.y = tr.quaternions[1];
            quatOut.z = tr.quaternions[2];
            quatOut.w = tr.quaternions[3];
            if (velOut) {
                velOut.x = 0;
                velOut.y = 0;
                velOut.z = 0;
            }
            return true;
        }
        if (timeSec >= tr.times[len - 1]) {
            const last = len - 1;
            posOut.x = tr.positions[last * 3 + 0];
            posOut.y = tr.positions[last * 3 + 1];
            posOut.z = tr.positions[last * 3 + 2];
            quatOut.x = tr.quaternions[last * 4 + 0];
            quatOut.y = tr.quaternions[last * 4 + 1];
            quatOut.z = tr.quaternions[last * 4 + 2];
            quatOut.w = tr.quaternions[last * 4 + 3];
            if (velOut) {
                velOut.x = 0;
                velOut.y = 0;
                velOut.z = 0;
            }
            return true;
        }

        const i1 = findUpperBoundFrame(tr.times, len, timeSec);
        const i0 = Math.max(0, i1 - 1);
        const t0 = tr.times[i0];
        const t1 = tr.times[i1];
        const dt = t1 - t0;
        const alpha = dt > 0 ? (timeSec - t0) / dt : 0;

        const dx = tr.positions[i1 * 3 + 0] - tr.positions[i0 * 3 + 0];
        const dy = tr.positions[i1 * 3 + 1] - tr.positions[i0 * 3 + 1];
        const dz = tr.positions[i1 * 3 + 2] - tr.positions[i0 * 3 + 2];

        posOut.x = tr.positions[i0 * 3 + 0] + dx * alpha;
        posOut.y = tr.positions[i0 * 3 + 1] + dy * alpha;
        posOut.z = tr.positions[i0 * 3 + 2] + dz * alpha;

        if (velOut) {
            const invDt = dt > 1e-6 ? 1 / dt : 0;
            velOut.x = dx * invDt;
            velOut.y = dy * invDt;
            velOut.z = dz * invDt;
        }

        _q0.set(tr.quaternions[i0 * 4 + 0], tr.quaternions[i0 * 4 + 1], tr.quaternions[i0 * 4 + 2], tr.quaternions[i0 * 4 + 3]);
        _q1.set(tr.quaternions[i1 * 4 + 0], tr.quaternions[i1 * 4 + 1], tr.quaternions[i1 * 4 + 2], tr.quaternions[i1 * 4 + 3]);
        // glTF LINEAR rotation sampling is normalized lerp along the shortest arc; match it exactly.
        const sgn = _q0.dot(_q1) < 0 ? -1 : 1;
        _q0.set(
            _q0.x + (_q1.x * sgn - _q0.x) * alpha,
            _q0.y + (_q1.y * sgn - _q0.y) * alpha,
            _q0.z + (_q1.z * sgn - _q0.z) * alpha,
            _q0.w + (_q1.w * sgn - _q0.w) * alpha,
        ).normalize();
        quatOut.x = _q0.x;
        quatOut.y = _q0.y;
        quatOut.z = _q0.z;
        quatOut.w = _q0.w;
        return true;
    }

    /**
     * Scrubs Koota SoA stores and live Rapier `RigidBody` poses (`VehicleTrait`, `ActorTrait`, `AssemblyTrait`).
     */
    applyToWorld(world: World, rapierWorld: Pick<RAPIER.World, "getRigidBody"> | null | undefined, timeSec: number): void {
        const pos = _scrubPos;
        const quat = _scrubQuat;
        const linVel = _scrubVel;
        pos.x = 0;
        pos.y = 0;
        pos.z = 0;
        quat.x = 0;
        quat.y = 0;
        quat.z = 0;
        quat.w = 1;
        linVel.x = 0;
        linVel.y = 0;
        linVel.z = 0;

        world.query(kinematicsQuery).useStores(([xf, vel], entities) => {
            for (let i = 0; i < entities.length; i++) {
                const ent = entities[i] as Entity;
                const nodeName = this.keyFor(ent, false);
                if (!nodeName || !this.sampleNodeAt(nodeName, timeSec, pos, quat, linVel))
                    continue;

                const { entityId } = unpackEntity(ent);
                const trk = this.tracks.get(nodeName);
                if (trk && !trk.hasPosition) {
                    pos.x = xf.x[entityId];
                    pos.y = xf.y[entityId];
                    pos.z = xf.z[entityId];
                    linVel.x = 0;
                    linVel.y = 0;
                    linVel.z = 0;
                }
                if (trk && !trk.hasRotation) {
                    quat.x = xf.qx[entityId];
                    quat.y = xf.qy[entityId];
                    quat.z = xf.qz[entityId];
                    quat.w = xf.qw[entityId];
                }
                xf.x[entityId] = pos.x;
                xf.y[entityId] = pos.y;
                xf.z[entityId] = pos.z;
                xf.qx[entityId] = quat.x;
                xf.qy[entityId] = quat.y;
                xf.qz[entityId] = quat.z;
                xf.qw[entityId] = quat.w;
                vel.vx[entityId] = linVel.x;
                vel.vy[entityId] = linVel.y;
                vel.vz[entityId] = linVel.z;
                vel.speedKmh[entityId] = Math.hypot(linVel.x, linVel.y, linVel.z) * 3.6;

                if (!rapierWorld)
                    continue;

                if (ent.has(VehicleTrait)) {
                    const v = ent.get(VehicleTrait);
                    const rawBody = v?.handle?.body ?? null;
                    if (rawBody && isLiveRapierBody(rapierWorld, rawBody) && v?.handle && rawBody.isEnabled()) {
                        rawBody.setTranslation(pos, true);
                        rawBody.setRotation(quat, true);
                        rawBody.setLinvel(linVel, true);
                        rawBody.setAngvel(_zeroVec, true);
                        v.handle.currPos.set(pos.x, pos.y, pos.z);
                        v.handle.currQuat.set(quat.x, quat.y, quat.z, quat.w);
                        v.jointsHandle?.syncBodiesToParent();
                    }
                }
                else if (ent.has(ActorTrait)) {
                    const a = ent.get(ActorTrait);
                    const rawBody = a?.handle?.body ?? null;
                    if (rawBody && isLiveRapierBody(rapierWorld, rawBody) && a?.handle && rawBody.isEnabled()) {
                        rawBody.setTranslation(pos, true);
                        rawBody.setRotation(quat, true);
                        rawBody.setLinvel(linVel, true);
                        rawBody.setAngvel(_zeroVec, true);
                        a.handle.currPos.set(pos.x, pos.y, pos.z);
                        a.handle.currQuat.set(quat.x, quat.y, quat.z, quat.w);
                    }
                }
                else if (ent.has(AssemblyTrait)) {
                    const a = ent.get(AssemblyTrait);
                    const asm = a?.handle ?? null;
                    if (asm && !a?.fixed) {
                        const rawBody = asm.getBody(a?.rootBodyName || "body");
                        if (rawBody && isLiveRapierBody(rapierWorld, rawBody)) {
                            rawBody.setTranslation(pos, true);
                            rawBody.setRotation(quat, true);
                            rawBody.setLinvel(linVel, true);
                            rawBody.setAngvel(_zeroVec, true);
                        }
                    }
                }
            }
        });
    }

    /**
     * Builds a `THREE.AnimationClip`. Tracks hold world-space transforms; when `scene` is supplied each
     * track is converted into the local space of its target node's parent so glTF TRS is correct.
     * Throws if a track has no matching node in `scene`.
     */
    toAnimationClip(clipName = "KolmoReplay", scene?: THREE.Object3D): THREE.AnimationClip {
        const keyframeTracks: THREE.KeyframeTrack[] = [];
        const missing: string[] = [];
        const inv = new THREE.Matrix4();
        const m = new THREE.Matrix4();
        const p = new THREE.Vector3();
        const q = new THREE.Quaternion();
        const sc = new THREE.Vector3();
        scene?.updateMatrixWorld(true);
        for (const tr of this.tracks.values()) {
            if (tr.length === 0)
                continue;
            const times = tr.times.slice(0, tr.length);
            const positions = tr.positions.slice(0, tr.length * 3);
            const quaternions = tr.quaternions.slice(0, tr.length * 4);
            if (scene) {
                const node = scene.getObjectByName(tr.nodeName);
                if (!node) {
                    missing.push(tr.nodeName);
                    continue;
                }
                if (node.parent) {
                    inv.copy(node.parent.matrixWorld).invert();
                    for (let i = 0; i < tr.length; i++) {
                        p.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
                        q.set(quaternions[i * 4], quaternions[i * 4 + 1], quaternions[i * 4 + 2], quaternions[i * 4 + 3]);
                        m.compose(p, q, sc.set(1, 1, 1)).premultiply(inv).decompose(p, q, sc);
                        positions[i * 3] = p.x;
                        positions[i * 3 + 1] = p.y;
                        positions[i * 3 + 2] = p.z;
                        quaternions[i * 4] = q.x;
                        quaternions[i * 4 + 1] = q.y;
                        quaternions[i * 4 + 2] = q.z;
                        quaternions[i * 4 + 3] = q.w;
                    }
                }
            }
            if (tr.hasPosition) {
                keyframeTracks.push(new THREE.VectorKeyframeTrack(`${tr.nodeName}.position`, times, positions));
            }
            if (tr.hasRotation) {
                keyframeTracks.push(new THREE.QuaternionKeyframeTrack(`${tr.nodeName}.quaternion`, times, quaternions));
            }
        }
        if (missing.length > 0)
            throw new Error(`KolmoSceneReplay: scene has no node named ${missing.map((n) => `"${n}"`).join(", ")}`);
        return new THREE.AnimationClip(clipName, this.maxTime, keyframeTracks);
    }

    static fromAnimationClip(clip: THREE.AnimationClip): KolmoSceneReplay {
        const posByNode = new Map<string, THREE.KeyframeTrack>();
        const quatByNode = new Map<string, THREE.KeyframeTrack>();
        let maxTrackTime = Math.max(0, Number.isFinite(clip.duration) ? clip.duration : 0);
        for (const track of clip.tracks) {
            const parsed = THREE.PropertyBinding.parseTrackName(track.name);
            if (!parsed.nodeName)
                continue;
            if (track.times.length > 0) {
                const lastT = track.times[track.times.length - 1]!;
                if (lastT > maxTrackTime) maxTrackTime = lastT;
            }
            if (parsed.propertyName === "position")
                posByNode.set(parsed.nodeName, track);
            else if (parsed.propertyName === "quaternion")
                quatByNode.set(parsed.nodeName, track);
        }

        const replay = new KolmoSceneReplay(Math.max(16, Math.ceil(maxTrackTime * 60) + 2));
        replay.maxTime = maxTrackTime;

        const allNodes = new Set<string>([...posByNode.keys(), ...quatByNode.keys()]);
        for (const nodeName of allNodes) {
            const pt = posByNode.get(nodeName);
            const qt = quatByNode.get(nodeName);
            let refTimes: Float32Array | number[] | undefined;
            if (pt && qt) {
                const merged: number[] = [];
                for (let i = 0; i < pt.times.length; i++) merged.push(pt.times[i]!);
                for (let i = 0; i < qt.times.length; i++) merged.push(qt.times[i]!);
                merged.sort((a, b) => a - b);
                const unique: number[] = [];
                for (let i = 0; i < merged.length; i++) {
                    const t = merged[i]!;
                    if (unique.length === 0 || t - unique[unique.length - 1]! > 1e-7) {
                        unique.push(t);
                    }
                }
                refTimes = unique;
            } else {
                refTimes = pt?.times ?? qt?.times;
            }
            if (!refTimes || refTimes.length === 0)
                continue;

            const count = refTimes.length;
            const createInterp = (tr: THREE.KeyframeTrack, buf: Float32Array): THREE.Interpolant =>
                (tr as unknown as { createInterpolant: (result: Float32Array) => THREE.Interpolant }).createInterpolant(buf);
            const pInterp = pt ? createInterp(pt, new Float32Array(3)) : null;
            const qInterp = qt ? createInterp(qt, new Float32Array(4)) : null;

            const buf: EntityTrackBuffer = {
                hasPosition: Boolean(pt),
                hasRotation: Boolean(qt),
                nodeName: sanitizeTrackNodeName(nodeName),
                times: new Float32Array(count),
                positions: new Float32Array(count * 3),
                quaternions: new Float32Array(count * 4),
                length: count,
            };

            for (let i = 0; i < count; i++) {
                const t = refTimes[i];
                buf.times[i] = t;
                if (pInterp) {
                    const pv = pInterp.evaluate(t) as Float32Array;
                    buf.positions[i * 3 + 0] = pv[0];
                    buf.positions[i * 3 + 1] = pv[1];
                    buf.positions[i * 3 + 2] = pv[2];
                }
                if (qInterp) {
                    const qv = qInterp.evaluate(t) as Float32Array;
                    buf.quaternions[i * 4 + 0] = qv[0];
                    buf.quaternions[i * 4 + 1] = qv[1];
                    buf.quaternions[i * 4 + 2] = qv[2];
                    buf.quaternions[i * 4 + 3] = qv[3];
                }
                else {
                    buf.quaternions[i * 4 + 3] = 1;
                }
            }
            replay.tracks.set(buf.nodeName, buf);
        }
        return replay;
    }

    async exportGlb(scene?: THREE.Object3D, clipName = "KolmoReplay"): Promise<Uint8Array> {
        ensureHeadlessFileReader();
        const clip = this.toAnimationClip(clipName, scene);
        const exportRoot = scene ?? new THREE.Scene();

        if (!scene) {
            for (const nodeName of this.tracks.keys()) {
                const node = new THREE.Object3D();
                node.name = nodeName;
                exportRoot.add(node);
            }
        }
        exportRoot.updateMatrixWorld(true);

        const exporter = new GLTFExporter();
        const res = await exporter.parseAsync(exportRoot, {
            binary: true,
            trs: true,
            onlyVisible: false,
            animations: [clip],
        });
        if (!(res instanceof ArrayBuffer)) {
            throw new Error("KolmoSceneReplay.exportGlb: expected binary ArrayBuffer from GLTFExporter");
        }
        return new Uint8Array(res);
    }

    static async parseGlb(glbBytes: Uint8Array | ArrayBuffer): Promise<{
        scene: THREE.Group;
        clips: THREE.AnimationClip[];
        replay: KolmoSceneReplay;
    }> {
        ensureHeadlessFileReader();
        const ab = glbBytes instanceof Uint8Array
            ? glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength)
            : glbBytes;
        const loader = new GLTFLoader();
        const gltf = await loader.parseAsync(ab as ArrayBuffer, "");
        const primary = gltf.animations[0];
        return {
            scene: gltf.scene,
            clips: gltf.animations,
            replay: primary ? KolmoSceneReplay.fromAnimationClip(primary) : new KolmoSceneReplay(),
        };
    }
}
