export const SCREEN_ARCHETYPE_IDS = [
    "crt-tv",
    "flat-monitor",
    "arcade-cabinet",
    "jumbotron",
    "smart-phone",
    "y2k-phone",
    "car-headunit",
    "appliance-vfd",
    "led-marquee",
    "fuel-totem",
    "cash-register",
] as const;

export type ScreenArchetypeId = (typeof SCREEN_ARCHETYPE_IDS)[number];

/** Realistic SI mass of each archetype at its stock dimensions. */
export const screenMassKg: Record<ScreenArchetypeId, number> = {
    "crt-tv": 34,
    "flat-monitor": 5.4,
    "arcade-cabinet": 115,
    "jumbotron": 4200,
    "smart-phone": 0.21,
    "y2k-phone": 0.135,
    "car-headunit": 1.4,
    "appliance-vfd": 14.5,
    "led-marquee": 28,
    "fuel-totem": 680,
    "cash-register": 9.2,
};
