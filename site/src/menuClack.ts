/**
 * Zero-asset procedural WebAudio mechanical detent, door hinge & breakaway panel synthesizer.
 * Synthesizes crisp cockpit switch detents ("click-clack"), hinged door unlatch swings,
 * and shear-pin panel breakaway pops with zero network assets or heap churn.
 */

export type ClackKind = "tick" | "clack" | "latch" | "door" | "bust";

let sharedCtx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (sharedCtx) {
    if (sharedCtx.state === "suspended") {
      void sharedCtx.resume().catch(() => {});
    }
    return sharedCtx;
  }
  const Ctor =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    sharedCtx = new Ctor();
    return sharedCtx;
  } catch {
    return null;
  }
}

function getImpulseNoise(ctx: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  const frames = Math.max(64, Math.floor(ctx.sampleRate * 0.06));
  const buf = ctx.createBuffer(1, frames, ctx.sampleRate);
  const ch = buf.getChannelData(0);
  // Deterministic xorshift32 transient burst
  let seed = 0x9e3779b9;
  for (let i = 0; i < frames; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const u = ((seed >>> 0) / 0xffffffff) * 2 - 1;
    const env = Math.exp(-i / (frames * 0.18));
    ch[i] = u * env;
  }
  noiseBuf = buf;
  return buf;
}

function scheduleDetentPulse(
  ctx: AudioContext,
  when: number,
  freqHz: number,
  endFreqHz: number,
  bandHz: number,
  q: number,
  gainPeak: number,
  durSec: number,
): void {
  const osc = ctx.createOscillator();
  const oscGain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(freqHz, when);
  osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreqHz), when + durSec);

  oscGain.gain.setValueAtTime(0.0001, when);
  oscGain.gain.linearRampToValueAtTime(gainPeak, when + 0.0016);
  oscGain.gain.exponentialRampToValueAtTime(0.0001, when + durSec);

  osc.connect(oscGain);
  oscGain.connect(ctx.destination);
  osc.start(when);
  osc.stop(when + durSec + 0.004);

  const src = ctx.createBufferSource();
  src.buffer = getImpulseNoise(ctx);
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.setValueAtTime(bandHz, when);
  bp.Q.setValueAtTime(q, when);

  const nGain = ctx.createGain();
  nGain.gain.setValueAtTime(gainPeak * 0.9, when);
  nGain.gain.exponentialRampToValueAtTime(0.0001, when + Math.min(0.042, durSec));

  src.connect(bp);
  bp.connect(nGain);
  nGain.connect(ctx.destination);
  src.start(when);
  src.stop(when + Math.min(0.046, durSec + 0.004));
}

export function playPanelClack(kind: ClackKind, index = 0): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const t0 = ctx.currentTime + 0.001;
  // Calibrated harmonic step across the 6 world rail panels
  const pitchMul = 1 + ((index % 6) - 2.5) * 0.038;

  switch (kind) {
    case "tick": {
      scheduleDetentPulse(ctx, t0, 1520 * pitchMul, 640 * pitchMul, 2700 * pitchMul, 4.2, 0.02, 0.013);
      break;
    }
    case "clack": {
      // Two-stage mechanical switch: crisp leaf contact ("click") + +18ms housing seat ("clack")
      scheduleDetentPulse(ctx, t0, 1860 * pitchMul, 780 * pitchMul, 3150 * pitchMul, 3.6, 0.065, 0.017);
      scheduleDetentPulse(ctx, t0 + 0.018, 660 * pitchMul, 190 * pitchMul, 1200 * pitchMul, 2.4, 0.078, 0.034);
      break;
    }
    case "latch": {
      scheduleDetentPulse(ctx, t0, 1560, 590, 2480, 3.2, 0.058, 0.02);
      scheduleDetentPulse(ctx, t0 + 0.023, 980, 390, 1750, 2.8, 0.052, 0.028);
      break;
    }
    case "door": {
      // Heavy hinged door release: latch snap + hinge swing + seal thud
      scheduleDetentPulse(ctx, t0, 1980 * pitchMul, 880 * pitchMul, 3400, 3.4, 0.075, 0.018);
      scheduleDetentPulse(ctx, t0 + 0.022, 460, 110, 820, 2.0, 0.11, 0.072);
      scheduleDetentPulse(ctx, t0 + 0.065, 740, 260, 1360, 2.5, 0.052, 0.044);
      break;
    }
    case "bust": {
      // Shear-pin panel breakaway: crisp rivet shear snap + sheet-metal pop + rush whoosh
      scheduleDetentPulse(ctx, t0, 2420 * pitchMul, 1120 * pitchMul, 3900, 3.8, 0.088, 0.016);
      scheduleDetentPulse(ctx, t0 + 0.014, 1280 * pitchMul, 340, 2150, 2.2, 0.095, 0.045);
      scheduleDetentPulse(ctx, t0 + 0.036, 360, 74, 640, 1.5, 0.115, 0.085);
      break;
    }
  }
}
