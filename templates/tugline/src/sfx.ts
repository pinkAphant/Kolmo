// A few synthesised blips, no audio files. Browsers only let a page make sound after a gesture, so `unlockAudio` is
// called from the Start button, and every function here does nothing until then (and nothing at all without WebAudio).

let ctx: AudioContext | null = null;
let muted = false;

export function unlockAudio(): void {
    try {
        ctx ??= new AudioContext();
        if (ctx.state === "suspended") void ctx.resume();
    } catch {
        ctx = null;
    }
}

export function setMuted(value: boolean): void {
    muted = value;
}

export function isMuted(): boolean {
    return muted;
}

function tone(frequency: number, delay: number, length: number, type: OscillatorType, peak: number): void {
    if (muted || ctx === null) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + length);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + length + 0.02);
}

/** A rising two-note chime; each step of the combo is a whole tone higher. */
export function playHaul(combo: number): void {
    const up = 2 ** (Math.max(combo - 1, 0) / 6);
    tone(523.25 * up, 0, 0.14, "triangle", 0.16);
    tone(783.99 * up, 0.08, 0.22, "triangle", 0.14);
}

/** The round is over. */
export function playEnd(): void {
    tone(392, 0, 0.22, "sine", 0.16);
    tone(293.66, 0.2, 0.4, "sine", 0.16);
}
