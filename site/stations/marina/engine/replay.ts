import { prepareRootForGltfExport } from "./cad/finalize.js";
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import type { VesselPose } from "./vesselPhysics.js";
import type { VesselRig } from "./vessels/types.js";

export interface ReplaySample {
  time: number;
  position: [number, number, number];
  rotation: [number, number, number, number];
  velocity: [number, number, number];
  submergedPercent: number;
  draftMetres: number;
  impactG: number;
}

const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();

function upperBound(times: Float32Array, length: number, t: number): number {
  let lo = 0;
  let hi = length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Allocation-free 60 Hz rigid-body trajectory recorder with live scrubbing
 * and Khronos glTF 2.0 animated `.glb` + JSON telemetry export.
 */
export class PhysicsReplayRecorder {
  private capacity: number;
  private times: Float32Array;
  private positions: Float32Array;
  private quaternions: Float32Array;
  private velocities: Float32Array;
  private submerged: Float32Array;
  private drafts: Float32Array;
  private impactGs: Float32Array;
  private count = 0;
  private startTime = -1;

  constructor(initialCapacity = 3600) {
    this.capacity = Math.max(64, initialCapacity);
    this.times = new Float32Array(this.capacity);
    this.positions = new Float32Array(this.capacity * 3);
    this.quaternions = new Float32Array(this.capacity * 4);
    this.velocities = new Float32Array(this.capacity * 3);
    this.submerged = new Float32Array(this.capacity);
    this.drafts = new Float32Array(this.capacity);
    this.impactGs = new Float32Array(this.capacity);
  }

  get frameCount(): number {
    return this.count;
  }

  get durationSec(): number {
    return this.count > 0 ? this.times[this.count - 1]! : 0;
  }

  clear(): void {
    this.count = 0;
    this.startTime = -1;
  }

  private grow(): void {
    const nextCap = this.capacity * 2;
    const growArr = (src: Float32Array, stride: number) => {
      const dst = new Float32Array(nextCap * stride);
      dst.set(src);
      return dst;
    };
    this.times = growArr(this.times, 1);
    this.positions = growArr(this.positions, 3);
    this.quaternions = growArr(this.quaternions, 4);
    this.velocities = growArr(this.velocities, 3);
    this.submerged = growArr(this.submerged, 1);
    this.drafts = growArr(this.drafts, 1);
    this.impactGs = growArr(this.impactGs, 1);
    this.capacity = nextCap;
  }

  capture(
    clockTime: number,
    pose: VesselPose,
    vx: number,
    vy: number,
    vz: number,
    submergedPercent: number,
    draftMetres: number,
    impactG: number,
  ): void {
    if (!Number.isFinite(clockTime)) return;
    if (this.startTime < 0) this.startTime = clockTime;
    const t = Math.max(0, clockTime - this.startTime);
    if (this.count > 0 && t < this.times[this.count - 1]!) return;
    if (this.count >= this.capacity) this.grow();
    const f = this.count > 0 && t <= this.times[this.count - 1]! ? this.count - 1 : this.count++;
    this.times[f] = t;
    this.positions[f * 3] = pose.position[0];
    this.positions[f * 3 + 1] = pose.position[1];
    this.positions[f * 3 + 2] = pose.position[2];
    this.quaternions[f * 4] = pose.rotation[0];
    this.quaternions[f * 4 + 1] = pose.rotation[1];
    this.quaternions[f * 4 + 2] = pose.rotation[2];
    this.quaternions[f * 4 + 3] = pose.rotation[3];
    this.velocities[f * 3] = vx;
    this.velocities[f * 3 + 1] = vy;
    this.velocities[f * 3 + 2] = vz;
    this.submerged[f] = submergedPercent;
    this.drafts[f] = draftMetres;
    this.impactGs[f] = impactG;
  }

  sampleAt(timeSec: number, out: ReplaySample): boolean {
    if (this.count === 0) return false;
    const t = Math.max(0, Math.min(this.durationSec, timeSec));
    const i1 = upperBound(this.times, this.count, t);
    const i0 = Math.max(0, i1 - 1);
    const t0 = this.times[i0]!;
    const dt = this.times[i1]! - t0;
    const alpha = dt > 1e-9 ? (t - t0) / dt : 0;

    out.time = t;
    for (let k = 0; k < 3; k += 1) {
      out.position[k] = this.positions[i0 * 3 + k]! + (this.positions[i1 * 3 + k]! - this.positions[i0 * 3 + k]!) * alpha;
      out.velocity[k] = this.velocities[i0 * 3 + k]! + (this.velocities[i1 * 3 + k]! - this.velocities[i0 * 3 + k]!) * alpha;
    }
    _q0.set(this.quaternions[i0 * 4]!, this.quaternions[i0 * 4 + 1]!, this.quaternions[i0 * 4 + 2]!, this.quaternions[i0 * 4 + 3]!);
    _q1.set(this.quaternions[i1 * 4]!, this.quaternions[i1 * 4 + 1]!, this.quaternions[i1 * 4 + 2]!, this.quaternions[i1 * 4 + 3]!);
    if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
    _q0.set(
      _q0.x + (_q1.x - _q0.x) * alpha,
      _q0.y + (_q1.y - _q0.y) * alpha,
      _q0.z + (_q1.z - _q0.z) * alpha,
      _q0.w + (_q1.w - _q0.w) * alpha,
    ).normalize();
    out.rotation[0] = _q0.x;
    out.rotation[1] = _q0.y;
    out.rotation[2] = _q0.z;
    out.rotation[3] = _q0.w;
    out.submergedPercent = this.submerged[i0]! + (this.submerged[i1]! - this.submerged[i0]!) * alpha;
    out.draftMetres = this.drafts[i0]! + (this.drafts[i1]! - this.drafts[i0]!) * alpha;
    out.impactG = this.impactGs[i0]! + (this.impactGs[i1]! - this.impactGs[i0]!) * alpha;
    return true;
  }

  toAnimationClip(nodeName: string, clipName = "MarinaPhysicsReplay"): THREE.AnimationClip {
    const times = this.times.slice(0, this.count);
    const positions = this.positions.slice(0, this.count * 3);
    const quaternions = this.quaternions.slice(0, this.count * 4);
    return new THREE.AnimationClip(clipName, this.durationSec, [
      new THREE.VectorKeyframeTrack(`${nodeName}.position`, times, positions),
      new THREE.QuaternionKeyframeTrack(`${nodeName}.quaternion`, times, quaternions),
    ]);
  }

  toTraceJson(rig: VesselRig): string {
    const frames: ReplaySample[] = [];
    for (let i = 0; i < this.count; i += 1) {
      frames.push({
        time: Number(this.times[i]!.toFixed(4)),
        position: [this.positions[i * 3]!, this.positions[i * 3 + 1]!, this.positions[i * 3 + 2]!],
        rotation: [this.quaternions[i * 4]!, this.quaternions[i * 4 + 1]!, this.quaternions[i * 4 + 2]!, this.quaternions[i * 4 + 3]!],
        velocity: [this.velocities[i * 3]!, this.velocities[i * 3 + 1]!, this.velocities[i * 3 + 2]!],
        submergedPercent: this.submerged[i]!,
        draftMetres: this.drafts[i]!,
        impactG: this.impactGs[i]!,
      });
    }
    return JSON.stringify({
      format: "marina.physics-replay.v1",
      craftId: rig.spec.id,
      massKg: rig.mass.massKg,
      durationSec: this.durationSec,
      frameCount: this.count,
      frames,
    }, null, 2);
  }

  async exportGlb(rig: VesselRig): Promise<Uint8Array> {
    if (this.count === 0) throw new Error("No recorded frames to export");
    const scene = new THREE.Scene();
    const clone = rig.root.clone(true);
    const tempGeometries = prepareRootForGltfExport(clone);
    const nodeName = `${rig.spec.id}_craft`;
    clone.name = nodeName;
    clone.position.set(this.positions[0]!, this.positions[1]!, this.positions[2]!);
    clone.quaternion.set(this.quaternions[0]!, this.quaternions[1]!, this.quaternions[2]!, this.quaternions[3]!);
    scene.add(clone);
    scene.updateMatrixWorld(true);
    const clip = this.toAnimationClip(nodeName, `${rig.spec.id}_replay`);
    try {
      const result = await new GLTFExporter().parseAsync(scene, {
        binary: true,
        trs: true,
        onlyVisible: false,
        animations: [clip],
      });
      if (!(result instanceof ArrayBuffer)) throw new Error("GLTFExporter did not return binary ArrayBuffer");
      return new Uint8Array(result);
    } finally {
      tempGeometries.forEach((geo) => geo.dispose());
    }
  }
}

export const physicsReplay = new PhysicsReplayRecorder();

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
