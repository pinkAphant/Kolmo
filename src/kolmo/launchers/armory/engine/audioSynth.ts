import type {
  AmmoVariantId,
  TargetMaterialId,
  WeaponArchetypeId,
} from '../types/physicsSchema.js';

/**
 * Procedural Web Audio mechanical and material-reactive ballistic synthesizer.
 */
class MechanicalAudioSynth {
  private ctx: AudioContext | null = null;
  public muted = false;

  private getCtx(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) this.ctx = new Ctx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public playFire(archetype: WeaponArchetypeId, timeScale = 1.0): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pitchScale = Math.max(0.35, Math.min(1.0, timeScale));

    const dur =
      archetype === 'rpg'
        ? 0.42
        : archetype === 'rotary-gl'
          ? 0.28
          : archetype === 'shotgun' || archetype === 'bolt-rifle'
            ? 0.24
            : archetype === 'revolver'
              ? 0.19
              : 0.11;
    const bufLen = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      const env =
        archetype === 'rpg' || archetype === 'rotary-gl'
          ? Math.sin((i / bufLen) * Math.PI) * 0.85
          : Math.exp(-i / (bufLen * (archetype === 'shotgun' || archetype === 'bolt-rifle' ? 0.34 : 0.2)));
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = archetype === 'rpg' || archetype === 'rotary-gl' ? 'bandpass' : 'lowpass';
    const baseFreq =
      archetype === 'shotgun'
        ? 950
        : archetype === 'rotary-gl'
          ? 420
          : archetype === 'rpg'
            ? 640
            : archetype === 'bolt-rifle'
              ? 1350
              : archetype === 'revolver'
                ? 1180
                : archetype === 'smg'
                  ? 1850
                  : 1550;
    filter.frequency.setValueAtTime(baseFreq * pitchScale, now);
    filter.frequency.exponentialRampToValueAtTime(140 * pitchScale, now + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(
      archetype === 'shotgun' || archetype === 'bolt-rifle' || archetype === 'revolver' ? 0.28 : 0.22,
      now
    );
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);

    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = archetype === 'rotary-gl' ? 'sine' : 'triangle';
    const startHz =
      archetype === 'rotary-gl'
        ? 115
        : archetype === 'shotgun' || archetype === 'bolt-rifle'
          ? 145
          : archetype === 'revolver'
            ? 195
            : 280;
    osc.frequency.setValueAtTime(startHz * pitchScale, now);
    osc.frequency.exponentialRampToValueAtTime(42 * pitchScale, now + (archetype === 'rotary-gl' ? 0.14 : 0.06));
    oGain.gain.setValueAtTime(archetype === 'rotary-gl' ? 0.34 : 0.24, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + (archetype === 'rotary-gl' ? 0.16 : 0.07));
    osc.connect(oGain);
    oGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + (archetype === 'rotary-gl' ? 0.17 : 0.075));
  }

  /**
   * Material-reactive impact acoustics:
   * - `steel`: Euler-Bernoulli inharmonic plate modal bank [1.0, 2.76, 5.40, 8.92] + 2.4kHz clang transient
   * - `wood`: Damped 210Hz timber cavity thud + high-frequency splinter crack
   * - `concrete`: Low masonry impact punch + granular spall clatter
   * - `incendiary`: Adds thermal flash sizzle/crackle layer
   */
  public playMaterialImpact(
    material: TargetMaterialId,
    distanceM = 25,
    bullseye = false,
    ammoType: AmmoVariantId = 'ball'
  ): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const delay = Math.min(0.14, Math.max(0, distanceM * 0.00075));
    const now = ctx.currentTime + delay;
    const atten = Math.max(0.32, 1 / (1 + distanceM * 0.004));

    if (material === 'steel') {
      const f0 = bullseye ? 1160 : 910;
      const modes = [1.0, 2.76, 5.4, 8.92];
      const amps = [0.11, 0.065, 0.038, 0.02];
      const decays = [0.46, 0.31, 0.19, 0.11];

      for (let m = 0; m < modes.length; m++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const freq = f0 * modes[m];
        osc.frequency.setValueAtTime(freq * 1.04, now);
        osc.frequency.exponentialRampToValueAtTime(freq, now + 0.024);
        gain.gain.setValueAtTime(amps[m] * atten, now);
        gain.gain.exponentialRampToValueAtTime(0.0006, now + decays[m]);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + decays[m] + 0.015);
      }

      this.spawnNoiseBurst(ctx, now, 0.032, 'bandpass', 2450, 4.5, 0.16 * atten);
    } else if (material === 'wood') {
      const thud = ctx.createOscillator();
      const tGain = ctx.createGain();
      thud.type = 'triangle';
      thud.frequency.setValueAtTime(215, now);
      thud.frequency.exponentialRampToValueAtTime(78, now + 0.085);
      tGain.gain.setValueAtTime(0.2 * atten, now);
      tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      thud.connect(tGain);
      tGain.connect(ctx.destination);
      thud.start(now);
      thud.stop(now + 0.1);

      this.spawnNoiseBurst(ctx, now, 0.065, 'highpass', 1750, 1.4, 0.15 * atten);
    } else {
      const punch = ctx.createOscillator();
      const pGain = ctx.createGain();
      punch.type = 'sine';
      punch.frequency.setValueAtTime(140, now);
      punch.frequency.exponentialRampToValueAtTime(46, now + 0.08);
      pGain.gain.setValueAtTime(0.22 * atten, now);
      pGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      punch.connect(pGain);
      pGain.connect(ctx.destination);
      punch.start(now);
      punch.stop(now + 0.095);

      this.spawnNoiseBurst(ctx, now, 0.11, 'bandpass', 1420, 2.1, 0.17 * atten);
    }

    if (ammoType === 'incendiary') {
      this.spawnNoiseBurst(ctx, now + 0.006, 0.19, 'bandpass', 3200, 1.8, 0.14 * atten);
    }
  }

  private spawnNoiseBurst(
    ctx: AudioContext,
    startTime: number,
    durSec: number,
    filterType: BiquadFilterType,
    freqHz: number,
    qFactor: number,
    peakGain: number
  ): void {
    const bufLen = Math.max(64, Math.floor(ctx.sampleRate * durSec));
    const buffer = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufLen * 0.28));
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freqHz, startTime);
    filter.Q.setValueAtTime(qFactor, startTime);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.002, peakGain), startTime);
    gain.gain.exponentialRampToValueAtTime(0.0005, startTime + durSec);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(startTime);
  }

  public playTargetPing(distanceM = 10): void {
    this.playMaterialImpact('steel', distanceM, true, 'ball');
  }

  public playDryClick(): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1400, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.022);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.028);
  }

  public playMechanicalRack(isPump = false): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const offsets = isPump ? [0, 0.14] : [0, 0.09];
    offsets.forEach((delay, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      const t = now + delay;
      osc.frequency.setValueAtTime(idx === 0 ? 340 : 480, t);
      osc.frequency.exponentialRampToValueAtTime(160, t + 0.055);
      gain.gain.setValueAtTime(0.09, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.065);
    });
  }

  public playMagAction(inserting: boolean): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(inserting ? 260 : 520, now);
    osc.frequency.exponentialRampToValueAtTime(inserting ? 680 : 190, now + 0.075);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  public playCasingTink(intensity = 1.0): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const base = 3600 + Math.random() * 1400;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.88, now + 0.035);
    gain.gain.setValueAtTime(Math.min(0.045, 0.03 * intensity), now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.04);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
  }
}

export const audioSynth = new MechanicalAudioSynth();
