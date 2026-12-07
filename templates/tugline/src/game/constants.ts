/**
 * Every number the game is tuned with. The headless physics tests (physics.test.ts) run the same numbers against a
 * real Rapier world, so a change here is checked there.
 */

/** The one physics step. `<Physics timeStep>` and every `useBuoyancy` get this number; Kolmo refuses a mismatch. */
export const FIXED_DT = 1 / 60;

/** 9.8125 is exact in f32, so the engine's gravity and the solver's are the same number. */
export const GRAVITY = 9.8125;

/** The boat: a 3.6 m x 1.6 m hull at half the density of water, so it draws 0.25 m. Forward is -Z, the stern is +Z. */
export const BOAT = {
    halfExtents: [0.8, 0.25, 1.8] as const,
    density: 500,
    /** Per-slab wave sampling: the hull sees the wave under its bow and its stern. */
    slices: 4,
    drag: { linear: 0.12, quadratic: 0.1, angular: 0.3 },
    /** Forward push in newtons: about 7.3 m/s in calm water. */
    thrust: 6000,
    reverseThrust: 2400,
    /** Yaw rate the helm asks for, rad/s, from standstill and at full speed. */
    yawRate: 1.15,
    yawRateFast: 0.65,
    /** Speed at which the helm has dropped to `yawRateFast`, m/s. */
    yawFastSpeed: 7,
    /** How hard the steering torque chases the asked-for yaw rate, 1/s. */
    yawGain: 5,
    /** Roll and pitch rate the bilge keels take out of the hull, 1/s. */
    tiltDamping: 4,
    /** Sideways speed the keel takes out of the hull, 1/s. */
    keel: 3.5,
    /** Where the line is made fast, in the hull's frame. */
    tow: [0, 0.15, 1.85] as const,
} as const;

/** The longline: floats on rope joints behind the stern. */
export const LINE = {
    floats: 8,
    /** Rope between neighbours, metres. */
    spacing: 1.7,
    floatRadius: 0.22,
    floatDensity: 400,
} as const;

/** A drifting crate. Any part of the line within `catchRadius` of a crate's centre hauls it in. */
export const CRATE = {
    halfExtents: [0.4, 0.25, 0.4] as const,
    density: 350,
    count: 9,
    catchRadius: 1.1,
    /** Points per crate before the combo. */
    points: 100,
} as const;

/** The play area: a circle of this radius around the start. Past it the boat is pushed back and crates are lost. */
export const ARENA = {
    radius: 80,
    /** Crates enter in a band this far inside the upstream edge. */
    spawnBand: 18,
    /** Push back on the boat, m/s^2 per metre past the edge. */
    push: 0.9,
} as const;

export const ROUND = {
    seconds: 90,
    /** A haul within this many seconds of the last one raises the combo. */
    comboWindow: 4,
    maxCombo: 5,
} as const;

export type SeaStateId = "calm" | "choppy" | "rough";

export interface SeaState {
    id: SeaStateId;
    label: string;
    /** Longest wavelength in metres and the amplitude of that wave. */
    wavelength: number;
    amplitude: number;
    steepness: number;
    /** Current that carries the crates, m/s, along +X. */
    current: number;
    /** How much of the highest crests the shader whitens, 0 to 1. */
    foam: number;
    /** Seed of the wave spectrum. */
    seed: number;
}

export const SEA_STATES: Readonly<Record<SeaStateId, SeaState>> = {
    calm: { id: "calm", label: "Calm", wavelength: 26, amplitude: 0.08, steepness: 0.5, current: 0.3, foam: 0.1, seed: 11 },
    choppy: { id: "choppy", label: "Choppy", wavelength: 24, amplitude: 0.17, steepness: 0.7, current: 0.55, foam: 0.5, seed: 7 },
    rough: { id: "rough", label: "Rough", wavelength: 28, amplitude: 0.3, steepness: 0.7, current: 0.8, foam: 0.9, seed: 23 },
};

export const SEA_STATE_IDS: readonly SeaStateId[] = ["calm", "choppy", "rough"];

/** Heading of the swell in radians (the wave field's convention: 0 is +X). It runs with the current, so the crates ride it. */
export const SWELL_HEADING = 0.35;
