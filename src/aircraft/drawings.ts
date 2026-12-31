/** Fuselage stations and lateral dimensions of the controlled surfaces in meters. */
export const airframeDrawings = {
  "helicopter": { halfSpan: 2.68, tail: -4.30, nose: 1.72 },
  "jetpack": { halfSpan: 0.42, tail: -0.25, nose: 0.15 },
  "quad-drone": { halfSpan: 1.06, tail: -0.92, nose: 1.14 },
  "prop-plane": { halfSpan: 4.25, tail: -3.12, nose: 2.34 },
  "starfighter": { halfSpan: 2.42, tail: -2.92, nose: 3.48 },
  "supersonic-jet": { halfSpan: 3.45, tail: -3.22, nose: 3.92 },
  spacecraft: { halfSpan: 1.74, tail: -1.85, nose: 1.85 },
} as const;
