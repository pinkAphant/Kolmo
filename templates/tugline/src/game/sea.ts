import { WaveField, createWaveSpectrum, createWaveSurface, type WaterSurface } from "@pinkaphant/kolmo/water";
import { SEA_STATES, SWELL_HEADING, type SeaState, type SeaStateId } from "./constants.js";

/** One sea: the wave field the shader draws and the surface the hulls float on are made from the same components. */
export interface Sea {
    readonly state: SeaState;
    readonly field: WaveField;
    readonly surface: WaterSurface;
}

export function createSea(id: SeaStateId): Sea {
    const state = SEA_STATES[id];
    const field = new WaveField({
        waves: createWaveSpectrum({
            seed: state.seed,
            count: 4,
            wavelength: state.wavelength,
            amplitude: state.amplitude,
            heading: SWELL_HEADING,
            spread: 0.45,
            steepness: state.steepness,
        }),
    });
    const surface = createWaveSurface(field, { current: { x: state.current, y: 0, z: 0 } });
    return { state, field, surface };
}
