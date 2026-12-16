export interface EmissionStep {
  accumulator: number;
  emitted: number;
}

/** Converts sparks/second to whole emissions with bounded frame catch-up. */
export function advanceSparkEmission(
  accumulator: number,
  deltaSeconds: number,
  ratePerSecond: number,
  maxCatchUp = 8
): EmissionStep {
  if (ratePerSecond <= 0 || deltaSeconds <= 0) return { accumulator: 0, emitted: 0 };
  const next = accumulator + ratePerSecond * deltaSeconds;
  const available = Math.floor(next + 1e-9);
  const emitted = Math.min(available, maxCatchUp);
  // Discard excess backlog after a long stall instead of emitting an unbounded burst.
  const remainder = available > maxCatchUp ? 0 : next - available;
  return { accumulator: remainder, emitted };
}

/** Cosmetic-only deterministic PRNG; never shared with physical simulation. */
export class SeededCosmeticRandom {
  private state: number;

  constructor(public readonly seed: number) {
    this.state = seed >>> 0 || 0x6d2b79f5;
  }

  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }
}

export function sparkRatePerSecond(throttle: number, boosted: boolean): number {
  if (throttle <= 0.25) return 0;
  return boosted ? 180 : 60;
}

export interface SparkParticleState {
  alive: number;
  maxLife: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  boost: boolean;
}

/** Advances cosmetic particles on a fixed clock with bounded catch-up. */
export function advanceSparkIntegration(
  states: readonly SparkParticleState[],
  accumulator: number,
  deltaSeconds: number,
  fixedDt = 1 / 120,
  maxCatchUpSteps = 6
): number {
  if (!Number.isFinite(fixedDt) || fixedDt <= 0) throw new RangeError('fixedDt must be positive and finite');
  if (!Number.isInteger(maxCatchUpSteps) || maxCatchUpSteps < 1) throw new RangeError('maxCatchUpSteps must be a positive integer');
  let remaining = Number.isFinite(accumulator) && accumulator > 0 ? accumulator : 0;
  if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return remaining;
  remaining = Math.min(remaining + deltaSeconds, fixedDt * maxCatchUpSteps);
  while (remaining + 1e-9 >= fixedDt) {
    remaining -= fixedDt;
    for (const state of states) {
      if (state.alive <= 0) continue;
      state.alive = Math.max(0, state.alive - fixedDt);
      state.px += state.vx * fixedDt;
      state.py += state.vy * fixedDt;
      state.pz += state.vz * fixedDt;
    }
  }
  return remaining;
}
