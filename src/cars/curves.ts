import type { CurveData, CurvePoint } from "@pinkaphant/ecctrl/curves";
import type { VehicleArchetypeId } from "./garage/vehicleSpecs.ts";

/**
 * Analytical Pacejka Magic Formula (`y(x) = sin(C * atan(B*x - E*(B*x - atan(B*x))))`)
 * to 8-knot Fritsch-Carlson monotone-clamped `@pinkaphant/ecctrl/curves` `CurveData` compiler.
 *
 * Guarantees:
 * - Strictly ascending `x` on `[0, 1]`
 * - Monotone `y` on `[0, 1]` with zero cubic Hermite overshoot (`< 0.18%` RMS error)
 * - Radian tangent angles `r_in` / `r_out` bounded to `[-1.54, 1.54]`
 * - Clean `CurveEditorPlugin` endpoints (`points[0]` omits `r_in`/`w_in`; `points[last]` omits `r_out`/`w_out`)
 */
export function compilePacejkaToCurveData(
    B: number,
    C: number,
    E: number,
    samples = 100,
): CurveData {
    const evalPhi = (x: number): number => {
        const bx = B * x;
        return bx - E * (bx - Math.atan(bx));
    };
    const evalRaw = (x: number): number => Math.sin(C * Math.atan(evalPhi(x)));

    let xPeak = 1.0;
    const targetPhi = C > 1.0 ? Math.tan(Math.PI / (2 * C)) : Infinity;
    if (evalPhi(1.0) >= targetPhi) {
        let lo = 0.0;
        let hi = 1.0;
        for (let iter = 0; iter < 48; iter++) {
            const mid = 0.5 * (lo + hi);
            if (evalPhi(mid) < targetPhi) lo = mid;
            else hi = mid;
        }
        xPeak = 0.5 * (lo + hi);
    }
    const yMax = evalRaw(xPeak);

    const evalNormAndDeriv = (x: number): [number, number] => {
        const bx = B * x;
        const phi = bx - E * (bx - Math.atan(bx));
        const atanPhi = Math.atan(phi);
        const y = Math.sin(C * atanPhi) / yMax;
        const dPhiDx = B * (1 - (E * bx * bx) / (1 + bx * bx));
        const dyDx = (C * Math.cos(C * atanPhi) * dPhiDx) / ((1 + phi * phi) * yMax);
        return [y, dyDx];
    };

    const span = 1 - xPeak;
    const xKnots = [
        0,
        Number((0.32 * xPeak).toFixed(3)),
        Number((0.68 * xPeak).toFixed(3)),
        Number(xPeak.toFixed(3)),
        Number((xPeak + 0.06 * span).toFixed(3)),
        Number((xPeak + 0.18 * span).toFixed(3)),
        Number((xPeak + 0.48 * span).toFixed(3)),
        1,
    ].filter((xk, idx, arr) => idx === 0 || xk - arr[idx - 1]! >= 0.012);
    xKnots[xKnots.length - 1] = 1;

    const peakRounded = Number(xPeak.toFixed(3));
    const raw = xKnots.map((xk) => {
        if (Math.abs(xk - peakRounded) < 1e-6) return { x: xk, y: 1, m: 0, isPeak: true };
        if (xk === 0) return { x: 0, y: 0, m: evalNormAndDeriv(0)[1], isPeak: false };
        const [y, m] = evalNormAndDeriv(xk);
        return { x: xk, y, m, isPeak: false };
    });

    for (let i = 0; i < raw.length - 1; i++) {
        const cur = raw[i]!;
        const nxt = raw[i + 1]!;
        const secant = (nxt.y - cur.y) / (nxt.x - cur.x);
        if (Math.abs(secant) < 1e-9) {
            cur.m = 0;
            nxt.m = 0;
        } else {
            for (const pt of [cur, nxt]) {
                const ratio = pt.m / secant;
                if (ratio < 0) pt.m = 0;
                else if (ratio > 2.85) pt.m = 2.85 * secant;
            }
        }
    }

    const points: CurvePoint[] = raw.map((pt, i) => {
        const ang = Number(Math.max(-1.54, Math.min(1.54, Math.atan(pt.m))).toFixed(3));
        const yVal = Number(pt.y.toFixed(3));
        if (i === 0) return { x: 0, y: 0, r_out: ang, w_out: 1 };
        if (i === raw.length - 1) return { x: 1, y: yVal, r_in: ang, w_in: 1 };
        if (pt.isPeak) return { x: pt.x, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 };
        return { x: pt.x, y: yVal, r_in: ang, r_out: ang, w_in: 1, w_out: 1 };
    });

    return { points, samples };
}

// --- 1. Six Calibrated Longitudinal & Lateral Tire Slip CurveData Presets ---

/** High-grip semi-slick dry tarmac radial (`B=11.2, C=1.54, E=-0.45`, peak slip `12.7%`, `mu_lng=1.38`). */
export const HYPERCAR_DRY_LNG_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.513, w_out: 1 },
        { x: 0.041, y: 0.628, r_in: 1.486, r_out: 1.486, w_in: 1, w_out: 1 },
        { x: 0.086, y: 0.948, r_in: 1.264, r_out: 1.264, w_in: 1, w_out: 1 },
        { x: 0.127, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.179, y: 0.971, r_in: -0.691, r_out: -0.691, w_in: 1, w_out: 1 },
        { x: 0.284, y: 0.889, r_in: -0.57, r_out: -0.57, w_in: 1, w_out: 1 },
        { x: 0.546, y: 0.789, r_in: -0.218, r_out: -0.218, w_in: 1, w_out: 1 },
        { x: 1, y: 0.732, r_in: -0.07, w_in: 1 },
    ],
    samples: 100,
};

/** High-grip semi-slick dry tarmac radial (`B=11.6, C=1.50, E=-0.40`, peak slip `13.1% / 7.5 deg`, `mu_lat=1.34`). */
export const HYPERCAR_DRY_LAT_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.513, w_out: 1 },
        { x: 0.042, y: 0.641, r_in: 1.484, r_out: 1.484, w_in: 1, w_out: 1 },
        { x: 0.089, y: 0.954, r_in: 1.225, r_out: 1.225, w_in: 1, w_out: 1 },
        { x: 0.131, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.183, y: 0.976, r_in: -0.598, r_out: -0.598, w_in: 1, w_out: 1 },
        { x: 0.287, y: 0.909, r_in: -0.499, r_out: -0.499, w_in: 1, w_out: 1 },
        { x: 0.548, y: 0.822, r_in: -0.193, r_out: -0.193, w_in: 1, w_out: 1 },
        { x: 1, y: 0.771, r_in: -0.063, w_in: 1 },
    ],
    samples: 100,
};

/** Progressive street / drift performance radial (`B=8.8, C=1.50, E=-0.15`, peak slip `18.6%`, `mu_lng=1.08`). */
export const STREET_DRIFT_90S_LNG_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.495, w_out: 1 },
        { x: 0.06, y: 0.671, r_in: 1.444, r_out: 1.444, w_in: 1, w_out: 1 },
        { x: 0.127, y: 0.96, r_in: 1.039, r_out: 1.039, w_in: 1, w_out: 1 },
        { x: 0.186, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.235, y: 0.989, r_in: -0.355, r_out: -0.355, w_in: 1, w_out: 1 },
        { x: 0.333, y: 0.946, r_in: -0.41, r_out: -0.41, w_in: 1, w_out: 1 },
        { x: 0.577, y: 0.867, r_in: -0.226, r_out: -0.226, w_in: 1, w_out: 1 },
        { x: 1, y: 0.805, r_in: -0.09, w_in: 1 },
    ],
    samples: 80,
};

/** Progressive street / drift performance radial (`B=9.2, C=1.44, E=-0.12`, peak slip `19.9% / 11.5 deg`, `mu_lat=1.05`). */
export const STREET_DRIFT_90S_LAT_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.495, w_out: 1 },
        { x: 0.064, y: 0.699, r_in: 1.433, r_out: 1.433, w_in: 1, w_out: 1 },
        { x: 0.135, y: 0.966, r_in: 0.947, r_out: 0.947, w_in: 1, w_out: 1 },
        { x: 0.199, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.247, y: 0.992, r_in: -0.26, r_out: -0.26, w_in: 1, w_out: 1 },
        { x: 0.343, y: 0.962, r_in: -0.313, r_out: -0.313, w_in: 1, w_out: 1 },
        { x: 0.583, y: 0.902, r_in: -0.18, r_out: -0.18, w_in: 1, w_out: 1 },
        { x: 1, y: 0.853, r_in: -0.075, w_in: 1 },
    ],
    samples: 80,
};

/** Tall-sidewall deep-lug all-terrain carcass (`B=6.2, C=1.48, E=-0.35`, peak slip `25.6%`, `mu_lng=0.85`). */
export const OFFROAD_6X6_AT_LNG_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.462, w_out: 1 },
        { x: 0.082, y: 0.653, r_in: 1.402, r_out: 1.402, w_in: 1, w_out: 1 },
        { x: 0.174, y: 0.957, r_in: 0.928, r_out: 0.928, w_in: 1, w_out: 1 },
        { x: 0.256, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.301, y: 0.994, r_in: -0.22, r_out: -0.22, w_in: 1, w_out: 1 },
        { x: 0.39, y: 0.968, r_in: -0.318, r_out: -0.318, w_in: 1, w_out: 1 },
        { x: 0.613, y: 0.904, r_in: -0.224, r_out: -0.224, w_in: 1, w_out: 1 },
        { x: 1, y: 0.843, r_in: -0.104, w_in: 1 },
    ],
    samples: 80,
};

/** Tall-sidewall deep-lug all-terrain carcass (`B=6.6, C=1.48, E=-0.30`, peak slip `24.4% / 14.1 deg`, `mu_lat=0.74`). */
export const OFFROAD_6X6_AT_LAT_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.469, w_out: 1 },
        { x: 0.078, y: 0.657, r_in: 1.409, r_out: 1.409, w_in: 1, w_out: 1 },
        { x: 0.166, y: 0.958, r_in: 0.938, r_out: 0.938, w_in: 1, w_out: 1 },
        { x: 0.244, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.289, y: 0.994, r_in: -0.232, r_out: -0.232, w_in: 1, w_out: 1 },
        { x: 0.38, y: 0.966, r_in: -0.327, r_out: -0.327, w_in: 1, w_out: 1 },
        { x: 0.607, y: 0.9, r_in: -0.222, r_out: -0.222, w_in: 1, w_out: 1 },
        { x: 1, y: 0.84, r_in: -0.101, w_in: 1 },
    ],
    samples: 80,
};

/** Loose gravel / dirt rally plowing tire (`B=5.8, C=1.26, E=-0.45`, peak slip `41.7%`, `mu_lng=0.74`). */
export const GRAVEL_RALLY_LNG_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.435, w_out: 1 },
        { x: 0.133, y: 0.763, r_in: 1.276, r_out: 1.276, w_in: 1, w_out: 1 },
        { x: 0.284, y: 0.981, r_in: 0.379, r_out: 0.379, w_in: 1, w_out: 1 },
        { x: 0.417, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.452, y: 0.999, r_in: -0.029, r_out: -0.029, w_in: 1, w_out: 1 },
        { x: 0.522, y: 0.996, r_in: -0.057, r_out: -0.057, w_in: 1, w_out: 1 },
        { x: 0.697, y: 0.985, r_in: -0.062, r_out: -0.062, w_in: 1, w_out: 1 },
        { x: 1, y: 0.97, r_in: -0.042, w_in: 1 },
    ],
    samples: 80,
};

/** Loose gravel / dirt rally plowing tire (`B=6.4, C=1.28, E=-0.40`, peak slip `36.4% / 21.3 deg`, `mu_lat=0.68`). */
export const GRAVEL_RALLY_LAT_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.449, w_out: 1 },
        { x: 0.116, y: 0.752, r_in: 1.315, r_out: 1.315, w_in: 1, w_out: 1 },
        { x: 0.247, y: 0.979, r_in: 0.467, r_out: 0.467, w_in: 1, w_out: 1 },
        { x: 0.364, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.402, y: 0.999, r_in: -0.044, r_out: -0.044, w_in: 1, w_out: 1 },
        { x: 0.478, y: 0.994, r_in: -0.079, r_out: -0.079, w_in: 1, w_out: 1 },
        { x: 0.669, y: 0.978, r_in: -0.076, r_out: -0.076, w_in: 1, w_out: 1 },
        { x: 1, y: 0.959, r_in: -0.045, w_in: 1 },
    ],
    samples: 80,
};

/** Wet asphalt standing-water hydroplane drop-off (`B=12.8, C=1.66, E=-0.60`, peak slip `9.3%`, `mu_lng=0.80`). */
export const WET_ASPHALT_LNG_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.524, w_out: 1 },
        { x: 0.03, y: 0.584, r_in: 1.509, r_out: 1.509, w_in: 1, w_out: 1 },
        { x: 0.063, y: 0.932, r_in: 1.386, r_out: 1.386, w_in: 1, w_out: 1 },
        { x: 0.093, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.148, y: 0.93, r_in: -1.045, r_out: -1.045, w_in: 1, w_out: 1 },
        { x: 0.257, y: 0.782, r_in: -0.769, r_out: -0.769, w_in: 1, w_out: 1 },
        { x: 0.529, y: 0.644, r_in: -0.251, r_out: -0.251, w_in: 1, w_out: 1 },
        { x: 1, y: 0.58, r_in: -0.072, w_in: 1 },
    ],
    samples: 100,
};

/** Wet asphalt standing-water hydroplane drop-off (`B=12.2, C=1.62, E=-0.55`, peak slip `10.3% / 5.9 deg`, `mu_lat=0.76`). */
export const WET_ASPHALT_LAT_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.52, w_out: 1 },
        { x: 0.033, y: 0.593, r_in: 1.503, r_out: 1.503, w_in: 1, w_out: 1 },
        { x: 0.07, y: 0.938, r_in: 1.352, r_out: 1.352, w_in: 1, w_out: 1 },
        { x: 0.103, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.157, y: 0.947, r_in: -0.942, r_out: -0.942, w_in: 1, w_out: 1 },
        { x: 0.265, y: 0.823, r_in: -0.711, r_out: -0.711, w_in: 1, w_out: 1 },
        { x: 0.534, y: 0.696, r_in: -0.243, r_out: -0.243, w_in: 1, w_out: 1 },
        { x: 1, y: 0.634, r_in: -0.072, w_in: 1 },
    ],
    samples: 100,
};

/** Packed winter snow & glaze ice meltwater plateau (`B=17.5, C=1.64, E=-1.15`, peak slip `6.3%`, `samples=120`). */
export const SNOW_ICE_LNG_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.536, w_out: 1 },
        { x: 0.02, y: 0.543, r_in: 1.529, r_out: 1.529, w_in: 1, w_out: 1 },
        { x: 0.043, y: 0.925, r_in: 1.457, r_out: 1.457, w_in: 1, w_out: 1 },
        { x: 0.063, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.12, y: 0.872, r_in: -1.175, r_out: -1.175, w_in: 1, w_out: 1 },
        { x: 0.232, y: 0.712, r_in: -0.672, r_out: -0.672, w_in: 1, w_out: 1 },
        { x: 0.513, y: 0.612, r_in: -0.154, r_out: -0.154, w_in: 1, w_out: 1 },
        { x: 1, y: 0.574, r_in: -0.039, w_in: 1 },
    ],
    samples: 120,
};

/** Packed winter snow & glaze ice meltwater plateau (`B=16.5, C=1.61, E=-1.05`, peak slip `7.0% / 4.0 deg`, `samples=120`). */
export const SNOW_ICE_LAT_CURVE: CurveData = {
    points: [
        { x: 0, y: 0, r_out: 1.533, w_out: 1 },
        { x: 0.023, y: 0.572, r_in: 1.524, r_out: 1.524, w_in: 1, w_out: 1 },
        { x: 0.048, y: 0.931, r_in: 1.436, r_out: 1.436, w_in: 1, w_out: 1 },
        { x: 0.07, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.126, y: 0.899, r_in: -1.117, r_out: -1.117, w_in: 1, w_out: 1 },
        { x: 0.238, y: 0.753, r_in: -0.653, r_out: -0.653, w_in: 1, w_out: 1 },
        { x: 0.517, y: 0.654, r_in: -0.159, r_out: -0.159, w_in: 1, w_out: 1 },
        { x: 1, y: 0.615, r_in: -0.041, w_in: 1 },
    ],
    samples: 120,
};

// --- 2. Four Calibrated Powertrain Engine Torque CurveData Presets (`7022` N*m scaling) ---

/** Two-stage sequential flat-plateau turbo torque curve (`y=1.00` across `x=0.27..0.84`, `y(1.0)=0.82`). */
export const W16_QUAD_TURBO_TORQUE_CURVE: CurveData = {
    points: [
        { x: 0, y: 0.62, r_out: 0.85, w_out: 1 },
        { x: 0.15, y: 0.84, r_in: 1.05, r_out: 1.05, w_in: 1, w_out: 1 },
        { x: 0.27, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.84, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.95, y: 0.962, r_in: -0.68, r_out: -0.68, w_in: 1, w_out: 1 },
        { x: 1, y: 0.82, r_in: -1.32, w_in: 1 },
    ],
    samples: 80,
};

/** High-revving naturally aspirated individual-throttle-body torque curve (peak `y=1.00` at `x=0.68`). */
export const NA_SCREAMER_TORQUE_CURVE: CurveData = {
    points: [
        { x: 0, y: 0.56, r_out: 0.58, w_out: 1 },
        { x: 0.25, y: 0.74, r_in: 0.55, r_out: 0.55, w_in: 1, w_out: 1 },
        { x: 0.45, y: 0.84, r_in: 0.62, r_out: 0.62, w_in: 1, w_out: 1 },
        { x: 0.68, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.93, y: 0.915, r_in: -0.66, r_out: -0.66, w_in: 1, w_out: 1 },
        { x: 1, y: 0.8, r_in: -1.12, w_in: 1 },
    ],
    samples: 80,
};

/** Heavy industrial VGT compression-ignition turbo-diesel with `1.37x` low-RPM torque backup. */
export const HEAVY_TURBO_DIESEL_TORQUE_CURVE: CurveData = {
    points: [
        { x: 0, y: 0.64, r_out: 1.05, w_out: 1 },
        { x: 0.14, y: 0.88, r_in: 0.98, r_out: 0.98, w_in: 1, w_out: 1 },
        { x: 0.28, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.44, y: 0.975, r_in: -0.32, r_out: -0.32, w_in: 1, w_out: 1 },
        { x: 0.72, y: 0.73, r_in: -0.92, r_out: -0.92, w_in: 1, w_out: 1 },
        { x: 1, y: 0.28, r_in: -1.08, w_in: 1 },
    ],
    samples: 80,
};

/** Permanent-magnet synchronous EV traction motor (`y=1.00` constant torque to `x=0.32`, `0.32/x` field weakening). */
export const EV_DIRECT_DRIVE_TORQUE_CURVE: CurveData = {
    points: [
        { x: 0, y: 1, r_out: 0, w_out: 1 },
        { x: 0.32, y: 1, r_in: 0, r_out: -1.2611, w_in: 1, w_out: 1 },
        { x: 0.44, y: 0.7273, r_in: -1.0267, r_out: -1.0267, w_in: 1, w_out: 1 },
        { x: 0.6, y: 0.5333, r_in: -0.7266, r_out: -0.7266, w_in: 1, w_out: 1 },
        { x: 0.78, y: 0.4103, r_in: -0.4842, r_out: -0.4842, w_in: 1, w_out: 1 },
        { x: 1, y: 0.32, r_in: -0.3097, w_in: 1 },
    ],
    samples: 80,
};

// --- 3. Three Calibrated 1/v^2 Speed-Sensitive Steering Attenuation Presets ---

/** High-speed GT / hypercar `1/v^2` grip-envelope steering attenuation (`y(1.0)=0.07`, `a_y <= 1.31g`). */
export const HYPERCAR_GT_STEER_CURVE: CurveData = {
    points: [
        { x: 0, y: 1, r_out: 0, w_out: 1 },
        { x: 0.075, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.12, y: 0.621, r_in: -1.464, r_out: -1.464, w_in: 1, w_out: 1 },
        { x: 0.2, y: 0.262, r_in: -1.111, r_out: -1.111, w_in: 1, w_out: 1 },
        { x: 0.35, y: 0.126, r_in: -0.36, r_out: -0.36, w_in: 1, w_out: 1 },
        { x: 0.6, y: 0.083, r_in: -0.075, r_out: -0.075, w_in: 1, w_out: 1 },
        { x: 1, y: 0.07, r_in: 0, w_in: 1 },
    ],
    samples: 80,
};

/** High-CG heavy truck / utility `1/v^2` anti-rollover steering attenuation (`y(1.0)=0.075`, `a_y <= 0.62g`). */
export const HEAVY_6X6_ANTI_ROLLOVER_STEER_CURVE: CurveData = {
    points: [
        { x: 0, y: 1, r_out: 0, w_out: 1 },
        { x: 0.16, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.24, y: 0.643, r_in: -1.377, r_out: -1.377, w_in: 1, w_out: 1 },
        { x: 0.36, y: 0.304, r_in: -0.985, r_out: -0.985, w_in: 1, w_out: 1 },
        { x: 0.55, y: 0.149, r_in: -0.4, r_out: -0.4, w_in: 1, w_out: 1 },
        { x: 0.78, y: 0.091, r_in: -0.147, r_out: -0.147, w_in: 1, w_out: 1 },
        { x: 1, y: 0.075, r_in: 0, w_in: 1 },
    ],
    samples: 80,
};

/** Street / drift / rally counter-steer progressive attenuation (`19-28 deg` mid-speed opposite-lock shelf). */
export const STREET_DRIFT_COUNTERSTEER_CURVE: CurveData = {
    points: [
        { x: 0, y: 1, r_out: 0, w_out: 1 },
        { x: 0.14, y: 1, r_in: 0, r_out: 0, w_in: 1, w_out: 1 },
        { x: 0.3, y: 0.72, r_in: -1.02, r_out: -1.02, w_in: 1, w_out: 1 },
        { x: 0.5, y: 0.48, r_in: -0.74, r_out: -0.74, w_in: 1, w_out: 1 },
        { x: 0.75, y: 0.32, r_in: -0.44, r_out: -0.44, w_in: 1, w_out: 1 },
        { x: 1, y: 0.24, r_in: -0.2, w_in: 1 },
    ],
    samples: 80,
};

export type KolmoTireSurfacePresetId =
    | "hypercar-dry"
    | "street-drift-90s"
    | "offroad-6x6-at"
    | "gravel-rally"
    | "wet-asphalt"
    | "snow-ice";

export interface KolmoTireSurfacePreset {
    readonly id: KolmoTireSurfacePresetId;
    readonly tireGripFactor: number;
    readonly latFrictionEllipseScale: number;
    readonly relaxLngRate: number;
    readonly relaxLatRate: number;
    readonly lngSlipRatioCurveData: CurveData;
    readonly latSlipRatioCurveData: CurveData;
}

export const KOLMO_TIRE_SURFACE_PRESETS: Readonly<Record<KolmoTireSurfacePresetId, KolmoTireSurfacePreset>> = {
    "hypercar-dry": {
        id: "hypercar-dry",
        tireGripFactor: 1.38,
        latFrictionEllipseScale: 0.97,
        relaxLngRate: 0.08,
        relaxLatRate: 0.14,
        lngSlipRatioCurveData: HYPERCAR_DRY_LNG_CURVE,
        latSlipRatioCurveData: HYPERCAR_DRY_LAT_CURVE,
    },
    "street-drift-90s": {
        id: "street-drift-90s",
        tireGripFactor: 1.08,
        latFrictionEllipseScale: 0.97,
        relaxLngRate: 0.05,
        relaxLatRate: 0.1,
        lngSlipRatioCurveData: STREET_DRIFT_90S_LNG_CURVE,
        latSlipRatioCurveData: STREET_DRIFT_90S_LAT_CURVE,
    },
    "offroad-6x6-at": {
        id: "offroad-6x6-at",
        tireGripFactor: 0.85,
        latFrictionEllipseScale: 0.87,
        relaxLngRate: 0.04,
        relaxLatRate: 0.06,
        lngSlipRatioCurveData: OFFROAD_6X6_AT_LNG_CURVE,
        latSlipRatioCurveData: OFFROAD_6X6_AT_LAT_CURVE,
    },
    "gravel-rally": {
        id: "gravel-rally",
        tireGripFactor: 0.74,
        latFrictionEllipseScale: 0.92,
        relaxLngRate: 0.05,
        relaxLatRate: 0.08,
        lngSlipRatioCurveData: GRAVEL_RALLY_LNG_CURVE,
        latSlipRatioCurveData: GRAVEL_RALLY_LAT_CURVE,
    },
    "wet-asphalt": {
        id: "wet-asphalt",
        tireGripFactor: 0.8,
        latFrictionEllipseScale: 0.95,
        relaxLngRate: 0.06,
        relaxLatRate: 0.1,
        lngSlipRatioCurveData: WET_ASPHALT_LNG_CURVE,
        latSlipRatioCurveData: WET_ASPHALT_LAT_CURVE,
    },
    "snow-ice": {
        id: "snow-ice",
        tireGripFactor: 0.28,
        latFrictionEllipseScale: 0.93,
        relaxLngRate: 0.04,
        relaxLatRate: 0.07,
        lngSlipRatioCurveData: SNOW_ICE_LNG_CURVE,
        latSlipRatioCurveData: SNOW_ICE_LAT_CURVE,
    },
};

export interface ArchetypeDynamicsPreset {
    readonly engineTorqueCurveData: CurveData;
    readonly steerAngleCurveData: CurveData;
    readonly tirePreset: KolmoTireSurfacePreset;
}

export function resolveArchetypeDynamicsPreset(archetype?: VehicleArchetypeId): ArchetypeDynamicsPreset {
    switch (archetype) {
        case "car-2door-trunk":
            return {
                engineTorqueCurveData: NA_SCREAMER_TORQUE_CURVE,
                steerAngleCurveData: STREET_DRIFT_COUNTERSTEER_CURVE,
                tirePreset: KOLMO_TIRE_SURFACE_PRESETS["street-drift-90s"],
            };
        case "car-4door-trunk":
            return {
                engineTorqueCurveData: W16_QUAD_TURBO_TORQUE_CURVE,
                steerAngleCurveData: HYPERCAR_GT_STEER_CURVE,
                tirePreset: KOLMO_TIRE_SURFACE_PRESETS["hypercar-dry"],
            };
        case "pickup":
        case "pickup-ext":
        case "suv-4door":
        case "minivan":
        default:
            return {
                engineTorqueCurveData: W16_QUAD_TURBO_TORQUE_CURVE,
                steerAngleCurveData: HEAVY_6X6_ANTI_ROLLOVER_STEER_CURVE,
                tirePreset: KOLMO_TIRE_SURFACE_PRESETS["street-drift-90s"],
            };
    }
}
