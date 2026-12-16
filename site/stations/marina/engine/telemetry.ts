import type { Vec3 } from "./cad/types.js";
import type { VesselId } from "./vessels/types.js";

export type ControlMode = "drive" | "deck" | "helm";

export interface Telemetry {
  craftId: VesselId;
  mode: ControlMode;
  ready: boolean;
  boostActive: boolean;
  boostCommand: boolean;
  playerLocal: Vec3 | null;
  nozzlePercent: number;
  throttleCommand: number;
  forwardThrustNewton: number;
  reverseThrustNewton: number;
  massKg: number;
  displacedLitres: number;
  submergedPercent: number;
  draftMetres: number;
  speedKmh: number;
  altitudeM: number;
  verticalSpeedMps: number;
  impactG: number;
  peakImpactG: number;
  peakSpeedKmh: number;
  maxPlungeM: number;
  maxAltitudeM: number;
  recording: boolean;
  replaying: boolean;
  replayDurationSec: number;
  replayTimeSec: number;
  replayFrames: number;
  thrustNewton: number;
  rudderAngleDeg: number;
  rudderForceNewton: number;
  waterplaneM2: number;
  finite: boolean;
}

export type MarinaCommand = "reset" | "interact" | "align-camera";

export function dispatchMarinaCommand(command: MarinaCommand): void {
  window.dispatchEvent(new Event(`marina-${command}`));
}

export function onMarinaCommand(command: MarinaCommand, listener: () => void): () => void {
  const type = `marina-${command}`;
  window.addEventListener(type, listener);
  return () => window.removeEventListener(type, listener);
}

export function dispatchMarinaDrop(heightM: number): void {
  window.dispatchEvent(new CustomEvent<number>("marina-drop", { detail: heightM }));
}

export function onMarinaDrop(listener: (heightM: number) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<number>).detail;
    if (Number.isFinite(detail) && detail >= 0) listener(detail);
  };
  window.addEventListener("marina-drop", handler);
  return () => window.removeEventListener("marina-drop", handler);
}

export interface ReplayControlEvent {
  action: "record-start" | "record-stop" | "play" | "live" | "scrub" | "clear";
  timeSec?: number;
}

export function dispatchReplayControl(detail: ReplayControlEvent): void {
  window.dispatchEvent(new CustomEvent<ReplayControlEvent>("marina-replay", { detail }));
}

export function onReplayControl(listener: (detail: ReplayControlEvent) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<ReplayControlEvent>).detail);
  window.addEventListener("marina-replay", handler);
  return () => window.removeEventListener("marina-replay", handler);
}

function createTelemetry(craftId: VesselId, massKg: number): Telemetry {
  return {
    craftId,
    mode: "drive",
    ready: false,
    boostActive: false,
    boostCommand: false,
    playerLocal: null,
    nozzlePercent: 0,
    throttleCommand: 0,
    forwardThrustNewton: 0,
    reverseThrustNewton: 0,
    massKg,
    displacedLitres: 0,
    submergedPercent: 0,
    draftMetres: 0,
    speedKmh: 0,
    altitudeM: 0,
    verticalSpeedMps: 0,
    impactG: 0,
    peakImpactG: 0,
    peakSpeedKmh: 0,
    maxPlungeM: 0,
    maxAltitudeM: 0,
    recording: false,
    replaying: false,
    replayDurationSec: 0,
    replayTimeSec: 0,
    replayFrames: 0,
    thrustNewton: 0,
    rudderAngleDeg: 0,
    rudderForceNewton: 0,
    waterplaneM2: 0,
    finite: true,
  };
}

export const telemetry: Telemetry = createTelemetry("jetski", 340);

export function resetTelemetry(craftId: VesselId, massKg: number): void {
  Object.assign(telemetry, createTelemetry(craftId, massKg));
}
