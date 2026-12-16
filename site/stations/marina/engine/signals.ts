import { useSyncExternalStore } from "react";
import { computed, signal, type ReadonlySignal } from "@preact/signals-core";
import { telemetry } from "./telemetry.js";

export const solverReadySignal = signal(false);
export const finiteStateSignal = signal(true);
export const recordingSignal = signal(false);
export const replayingSignal = signal(false);
export const replayHasFramesSignal = signal(false);
export const replayScrubbableSignal = signal(false);

export const spatialPromptVisibleSignal = signal(false);
export const spatialPromptTextSignal = signal("E · BOARD");
export const spatialPromptDisplaySignal = computed<"flex" | "none">(() =>
  spatialPromptVisibleSignal.value ? "flex" : "none",
);

export function useSignalValue<T>(sig: ReadonlySignal<T>): T {
  return useSyncExternalStore(
    (onStoreChange) => sig.subscribe(onStoreChange),
    () => sig.value,
    () => sig.value,
  );
}

export interface TelemetryDomRefs {
  main: HTMLElement | null;
  mass: HTMLElement | null;
  displaced: HTMLElement | null;
  submerged: HTMLElement | null;
  draft: HTMLElement | null;
  speed: HTMLElement | null;
  thrust: HTMLElement | null;
  alt: HTMLElement | null;
  peak: HTMLElement | null;
  plunge: HTMLElement | null;
  rudder: HTMLElement | null;
  boost: HTMLElement | null;
  replayBadge: HTMLElement | null;
  replayRange: HTMLInputElement | null;
  replayTimeText: HTMLElement | null;
}

export const telemetryDomRefs: TelemetryDomRefs = {
  main: null,
  mass: null,
  displaced: null,
  submerged: null,
  draft: null,
  speed: null,
  thrust: null,
  alt: null,
  peak: null,
  plunge: null,
  rudder: null,
  boost: null,
  replayBadge: null,
  replayRange: null,
  replayTimeText: null,
};

let lastDomPushMs = 0;

function setText(el: HTMLElement | null, next: string): void {
  if (el && el.textContent !== next) el.textContent = next;
}

function setAttr(el: HTMLElement | null, name: string, next: string): void {
  if (el && el.getAttribute(name) !== next) el.setAttribute(name, next);
}

export function syncDiscreteSignals(): void {
  if (solverReadySignal.value !== telemetry.ready) solverReadySignal.value = telemetry.ready;
  if (finiteStateSignal.value !== telemetry.finite) finiteStateSignal.value = telemetry.finite;
  if (recordingSignal.value !== telemetry.recording) recordingSignal.value = telemetry.recording;
  if (replayingSignal.value !== telemetry.replaying) replayingSignal.value = telemetry.replaying;
  const hasFrames = telemetry.replayFrames > 0;
  if (replayHasFramesSignal.value !== hasFrames) replayHasFramesSignal.value = hasFrames;
  const scrubbable = telemetry.replayFrames > 1;
  if (replayScrubbableSignal.value !== scrubbable) replayScrubbableSignal.value = scrubbable;
}

/**
 * Updates live HUD numeric text nodes and `<main data-*>` attributes directly from `useFrame`
 * without triggering React component tree re-renders.
 */
export function pushTelemetryToDom(force = false): void {
  syncDiscreteSignals();
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (!force && now - lastDomPushMs < 32) return;
  lastDomPushMs = now;

  const main = telemetryDomRefs.main;
  if (main) {
    setAttr(main, "data-nozzle-submersion", telemetry.nozzlePercent.toFixed(1));
    setAttr(main, "data-forward-thrust", telemetry.forwardThrustNewton.toFixed(1));
    setAttr(main, "data-reverse-thrust", telemetry.reverseThrustNewton.toFixed(1));
    setAttr(main, "data-rudder-deg", telemetry.rudderAngleDeg.toFixed(1));
    setAttr(main, "data-rudder-force", telemetry.rudderForceNewton.toFixed(1));
    setAttr(main, "data-throttle-command", String(telemetry.throttleCommand));
    setAttr(main, "data-boost-command", String(telemetry.boostCommand));
    const playerStr = telemetry.playerLocal
      ? `${telemetry.playerLocal[0].toFixed(3)},${telemetry.playerLocal[1].toFixed(3)},${telemetry.playerLocal[2].toFixed(3)}`
      : "";
    setAttr(main, "data-player-local", playerStr);
  }

  setText(telemetryDomRefs.mass, telemetry.massKg.toFixed(0));
  setText(telemetryDomRefs.displaced, telemetry.displacedLitres.toFixed(1));
  setText(telemetryDomRefs.submerged, telemetry.submergedPercent.toFixed(1));
  setText(telemetryDomRefs.draft, telemetry.draftMetres.toFixed(3));
  setText(telemetryDomRefs.speed, telemetry.speedKmh.toFixed(1));
  setText(telemetryDomRefs.thrust, telemetry.thrustNewton.toFixed(0));

  setText(telemetryDomRefs.alt, `${telemetry.altitudeM.toFixed(1)} m`);
  setText(telemetryDomRefs.peak, `${telemetry.peakImpactG.toFixed(1)} g`);
  setText(telemetryDomRefs.plunge, `${telemetry.maxPlungeM.toFixed(2)} m`);

  const boostEl = telemetryDomRefs.boost;
  if (boostEl) {
    const label = telemetry.boostActive ? "BOOST ACTIVE" : "BOOST READY";
    setText(boostEl, label);
    boostEl.classList.toggle("active", telemetry.boostActive);
  }

  const badgeText = telemetry.recording
    ? `REC ${telemetry.replayDurationSec.toFixed(1)}s`
    : telemetry.replaying
      ? `SCRUB ${telemetry.replayTimeSec.toFixed(2)}s`
      : `${telemetry.replayFrames} F`;
  setText(telemetryDomRefs.replayBadge, badgeText);

  const range = telemetryDomRefs.replayRange;
  if (range && document.activeElement !== range) {
    const maxStr = String(Math.max(0.01, telemetry.replayDurationSec));
    if (range.max !== maxStr) range.max = maxStr;
    range.value = String(Math.min(telemetry.replayDurationSec, telemetry.replayTimeSec));
  }
  setText(
    telemetryDomRefs.replayTimeText,
    `${telemetry.replayTimeSec.toFixed(2)} / ${telemetry.replayDurationSec.toFixed(2)} s`,
  );
}
