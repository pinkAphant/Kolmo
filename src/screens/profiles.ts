import type { ScreenArchetypeId } from "./compiler.ts";

/** Edited panel or enclosure, before fixed feet, stand and controls. */
export const screenProfiles: Record<ScreenArchetypeId, readonly [widthM: number, heightM: number, depthM: number]> = {
    "crt-tv": [0.680, 0.540, 0.440],
    "flat-monitor": [0.626, 0.362, 0.026],
    "arcade-cabinet": [0.680, 1.840, 0.780],
    "jumbotron": [9.600, 5.400, 1.10],
    "smart-phone": [0.076, 0.156, 0.0095],
    "y2k-phone": [0.048, 0.118, 0.022],
    "car-headunit": [0.188, 0.058, 0.165],
    "appliance-vfd": [0.520, 0.310, 0.390],
    "led-marquee": [1.960, 0.480, 0.180],
    "fuel-totem": [1.560, 4.800, 0.460],
    "cash-register": [0.380, 0.098, 0.420],
};
