import { CRATE } from "./constants.js";

/**
 * What the radar in the corner draws: the boat and the crates on the water plane. The scene writes it every physics
 * step and the radar reads it every frame; it is not React state, so it costs no render.
 */
export interface RadarState {
    ready: boolean;
    boatX: number;
    boatZ: number;
    /** Where the bow points, radians, atan2(forward x, -forward z): 0 is -Z, positive turns to +X. */
    heading: number;
    crates: Float64Array;
}

export const radar: RadarState = {
    ready: false,
    boatX: 0,
    boatZ: 0,
    heading: 0,
    crates: new Float64Array(CRATE.count * 2),
};
