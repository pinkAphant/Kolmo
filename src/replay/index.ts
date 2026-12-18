import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

export interface ReplaySample {
    readonly time: number;
    readonly tracks: Readonly<Record<string, { readonly position: readonly [number, number, number]; readonly quaternion: readonly [number, number, number, number] }>>;
}

/** Records named object tracks and exports them as a glTF animation. */
export class KolmoSceneReplay {
    private readonly samples: ReplaySample[] = [];
    private recording = false;

    get durationSec(): number {
        if (this.samples.length === 0) return 0;
        return this.samples[this.samples.length - 1]!.time - this.samples[0]!.time;
    }

    get trackNames(): readonly string[] {
        const names = new Set<string>();
        for (const sample of this.samples) {
            for (const name of Object.keys(sample.tracks)) names.add(name);
        }
        return [...names];
    }

    clear(): void {
        this.samples.length = 0;
    }

    setRecording(recording: boolean): void {
        this.recording = recording;
    }

    sample(time: number, tracks: ReplaySample["tracks"]): void {
        if (!this.recording) return;
        this.samples.push({ time, tracks });
    }

    async exportGlb(root?: THREE.Object3D, name = "KolmoReplay"): Promise<ArrayBuffer> {
        const scene = root ?? new THREE.Group();
        scene.name = name;
        const duration = this.durationSec;
        if (this.trackNames.length > 0 && duration > 0) {
            const times = this.samples.map((sample) => sample.time - this.samples[0]!.time);
            for (const trackName of this.trackNames) {
                const node = scene.getObjectByName(trackName) ?? new THREE.Object3D();
                node.name = sanitizeTrackNodeName(trackName);
                if (!node.parent) scene.add(node);
                const position = new Float32Array(times.length * 3);
                const quaternion = new Float32Array(times.length * 4);
                this.samples.forEach((sample, index) => {
                    const pose = sample.tracks[trackName];
                    const p = pose?.position ?? [0, 0, 0];
                    const q = pose?.quaternion ?? [0, 0, 0, 1];
                    position.set(p, index * 3);
                    quaternion.set(q, index * 4);
                });
                const clip = new THREE.AnimationClip(node.name, duration, [
                    new THREE.VectorKeyframeTrack(`${node.name}.position`, times, position),
                    new THREE.QuaternionKeyframeTrack(`${node.name}.quaternion`, times, quaternion),
                ]);
                scene.animations.push(clip);
            }
        }
        const exporter = new GLTFExporter();
        const parsed = await exporter.parseAsync(scene, { binary: true, animations: scene.animations });
        return parsed instanceof ArrayBuffer ? parsed : new TextEncoder().encode(JSON.stringify(parsed)).buffer;
    }
}

export function sanitizeTrackNodeName(name: string): string {
    const clean = name.trim().replace(/[^\w.-]+/g, "_");
    return clean || "track";
}
