import type { KhrCurveData } from "@khr3/core";
import {
    bakeCurveLUT,
    evaluateCurveLUT,
    type CurveLUT,
    type CurvePoint,
} from "@pinkaphant/ecctrl/curves";

export { bakeCurveLUT, evaluateCurveLUT, type CurveLUT, type CurvePoint };

export interface MagicFormulaParameters {
    readonly B: number;
    readonly C: number;
    readonly E: number;
}

export const LONGITUDINAL_MAGIC_FORMULA: MagicFormulaParameters = { B: 10, C: 1.9, E: 0.97 };
export const LATERAL_MAGIC_FORMULA: MagicFormulaParameters = { B: 12, C: 1.65, E: 0.95 };

export function magicFormula(slip: number, { B, C, E }: MagicFormulaParameters): number {
    const bx = B * slip;
    const inner = bx - E * (bx - Math.atan(bx));
    return Math.sin(C * Math.atan(inner));
}

export function magicFormulaDerivative(slip: number, { B, C, E }: MagicFormulaParameters): number {
    const bx = B * slip;
    const inner = bx - E * (bx - Math.atan(bx));
    const dInner = B * (1 - E + E / (1 + bx * bx));
    return (Math.cos(C * Math.atan(inner)) * C * dInner) / (1 + inner * inner);
}

export function sampleMagicFormula(params: MagicFormulaParameters, physicalSlipAtOne: number): KhrCurveData {
    const segments = 96;
    return {
        samples: 128,
        points: Array.from({ length: segments + 1 }, (_, i) => {
            const x = i / segments;
            const physicalSlip = x * physicalSlipAtOne;
            const tangent = Math.atan(magicFormulaDerivative(physicalSlip, params) * physicalSlipAtOne);
            return { x, y: magicFormula(physicalSlip, params), r_in: tangent, r_out: tangent };
        }),
    };
}

export const ENGINE_TORQUE_CURVE: KhrCurveData = {
    samples: 64,
    points: [
        { x: 0.0, y: 0.68, r_out: 0.45 },
        { x: 0.22, y: 0.86, r_in: 0.35, r_out: 0.32 },
        { x: 0.58, y: 1.0, r_in: 0.0, r_out: 0.0 },
        { x: 0.84, y: 0.92, r_in: -0.25, r_out: -0.45 },
        { x: 0.94, y: 0.73, r_in: -1.177, w_out: 0 },
        { x: 1.0, y: 0.0, w_in: 0 },
    ],
};

export const TORQUE_CURVE_PRESETS: readonly KhrCurveData[] = [
    ENGINE_TORQUE_CURVE,
    {
        samples: 64,
        points: [
            { x: 0.0, y: 0.94, r_out: 0.22 },
            { x: 0.28, y: 1.0, r_in: 0.0, r_out: -0.08 },
            { x: 0.68, y: 0.84, r_in: -0.35, r_out: -0.55 },
            { x: 0.92, y: 0.58, r_in: -1.1, w_out: 0 },
            { x: 1.0, y: 0.0, w_in: 0 },
        ],
    },
    {
        samples: 64,
        points: [
            { x: 0.0, y: 0.52, r_out: 0.25 },
            { x: 0.32, y: 0.74, r_in: 0.55, r_out: 0.68 },
            { x: 0.64, y: 1.0, r_in: 0.0, r_out: -0.1 },
            { x: 0.93, y: 0.82, r_in: -0.95, w_out: 0 },
            { x: 1.0, y: 0.0, w_in: 0 },
        ],
    },
    {
        samples: 64,
        points: [
            { x: 0.0, y: 0.56, r_out: 0.35 },
            { x: 0.45, y: 0.82, r_in: 0.42, r_out: 0.48 },
            { x: 0.82, y: 1.0, r_in: 0.0, r_out: -0.25 },
            { x: 0.96, y: 0.78, r_in: -1.25, w_out: 0 },
            { x: 1.0, y: 0.0, w_in: 0 },
        ],
    },
];

export const STEER_ANGLE_CURVE: KhrCurveData = {
    samples: 64,
    points: [
        { x: 0.0, y: 1.0, r_out: 0.0 },
        { x: 0.18, y: 0.96, r_in: -0.15, r_out: -0.35 },
        { x: 0.55, y: 0.56, r_in: -0.45, r_out: -0.32 },
        { x: 1.0, y: 0.34, r_in: -0.15 },
    ],
};

export const STEER_CURVE_PRESETS: readonly KhrCurveData[] = [
    STEER_ANGLE_CURVE,
    {
        samples: 64,
        points: [
            { x: 0.0, y: 1.0, r_out: 0.0 },
            { x: 0.35, y: 0.92, r_in: -0.2, r_out: -0.3 },
            { x: 0.75, y: 0.68, r_in: -0.35, r_out: -0.25 },
            { x: 1.0, y: 0.52, r_in: -0.15 },
        ],
    },
    {
        samples: 64,
        points: [
            { x: 0.0, y: 1.0, r_out: -0.1 },
            { x: 0.2, y: 0.82, r_in: -0.55, r_out: -0.55 },
            { x: 0.6, y: 0.42, r_in: -0.35, r_out: -0.22 },
            { x: 1.0, y: 0.24, r_in: -0.1 },
        ],
    },
    {
        samples: 64,
        points: [
            { x: 0.0, y: 1.0, r_out: 0.0 },
            { x: 0.5, y: 0.86, r_in: -0.25, r_out: -0.35 },
            { x: 1.0, y: 0.58, r_in: -0.2 },
        ],
    },
];

export const PACEJKA_LNG_SLIP_CURVE: KhrCurveData = sampleMagicFormula(LONGITUDINAL_MAGIC_FORMULA, 1);
export const PACEJKA_LAT_SLIP_CURVE: KhrCurveData = sampleMagicFormula(LATERAL_MAGIC_FORMULA, Math.PI / 2);

export const GRIP_FACTORS: readonly number[] = [1.0, 1.12, 1.24, 0.86];

export const TRACTION_MAGIC_PRESETS: readonly MagicFormulaParameters[] = [
    LONGITUDINAL_MAGIC_FORMULA,
    { B: 11.5, C: 1.88, E: 0.92 },
    { B: 13.5, C: 1.85, E: 0.86 },
    { B: 8.2, C: 1.72, E: 0.98 },
];

export const TORQUE_PRESET_LABELS = [
    "Nat-Asp Balanced",
    "Crawler Low-End",
    "Twin-Turbo Surge",
    "High-RPM Screamer",
] as const;

export const STEER_PRESET_LABELS = [
    "Progressive Street",
    "Quick-Lock Drift",
    "Highway Aero",
    "Arena Bullfighter",
] as const;

export const TRACTION_PRESET_LABELS = [
    "Street Sport (1.00x)",
    "Semi-Slick (1.12x)",
    "Track Compound (1.24x)",
    "Gravel / Drift (0.86x)",
] as const;

export interface KolmogorovDriveTune {
    readonly torqueIdx: number;
    readonly steerIdx: number;
    readonly splitIdx: number;
    readonly gripIdx: number;
}

export function unpackKolmogorovDriveTune(tuneByte: number): KolmogorovDriveTune {
    const b = tuneByte & 0xff;
    return {
        torqueIdx: b & 0x3,
        steerIdx: (b >>> 2) & 0x3,
        splitIdx: (b >>> 4) & 0x3,
        gripIdx: (b >>> 6) & 0x3,
    };
}

export function packKolmogorovDriveTune(t: KolmogorovDriveTune): number {
    return (
        ((t.torqueIdx & 0x3) |
            ((t.steerIdx & 0x3) << 2) |
            ((t.splitIdx & 0x3) << 4) |
            ((t.gripIdx & 0x3) << 6)) &
        0xff
    );
}

/**
 * 1-byte (`0x00..0xFF`) nibble encoder focusing directly on torque nibble (low 4 bits: `torqueIdx + steerIdx`)
 * and traction nibble (high 4 bits: `splitIdx + gripIdx`) for CurveLUT parameter packing.
 * Accepts either `(torqueNibble, tractionNibble)` or a full `KolmogorovDriveTune` object.
 */
export function encodeCurveLutByte(torqueNibble: number, tractionNibble: number): number;
export function encodeCurveLutByte(tune: KolmogorovDriveTune): number;
export function encodeCurveLutByte(torqueNibbleOrTune: number | KolmogorovDriveTune, tractionNibble = 0): number {
    if (typeof torqueNibbleOrTune === "object") {
        return packKolmogorovDriveTune(torqueNibbleOrTune);
    }
    return (((tractionNibble & 0x0f) << 4) | (torqueNibbleOrTune & 0x0f)) & 0xff;
}

export function decodeCurveLutByte(byte: number): {
    readonly byte: number;
    readonly torqueNibble: number;
    readonly tractionNibble: number;
    readonly tune: KolmogorovDriveTune;
    readonly torqueLabel: string;
    readonly steerLabel: string;
    readonly tractionLabel: string;
    readonly gripFactor: number;
} {
    const b = byte & 0xff;
    const tune = unpackKolmogorovDriveTune(b);
    return {
        byte: b,
        torqueNibble: b & 0x0f,
        tractionNibble: (b >>> 4) & 0x0f,
        tune,
        torqueLabel: TORQUE_PRESET_LABELS[tune.torqueIdx]!,
        steerLabel: STEER_PRESET_LABELS[tune.steerIdx]!,
        tractionLabel: TRACTION_PRESET_LABELS[tune.gripIdx]!,
        gripFactor: GRIP_FACTORS[tune.gripIdx] ?? 1.0,
    };
}

export interface BakedDriveCurveLuts {
    readonly byte: number;
    readonly tune: KolmogorovDriveTune;
    readonly torqueData: KhrCurveData;
    readonly steerData: KhrCurveData;
    readonly lngSlipData: KhrCurveData;
    readonly latSlipData: KhrCurveData;
    readonly torqueLut: CurveLUT;
    readonly steerLut: CurveLUT;
    readonly lngSlipLut: CurveLUT;
    readonly latSlipLut: CurveLUT;
    readonly gripFactor: number;
}

/**
 * Bakes all 4 `CurveLUT` lookup tables (`engineTorque`, `steerAngle`, `lngSlip`, `latSlip`)
 * from a single 1-byte (`0x00..0xFF`) descriptor using `@pinkaphant/ecctrl/curves`.
 */
export function bakeDriveCurveLuts(tuneByte: number): BakedDriveCurveLuts {
    const tune = unpackKolmogorovDriveTune(tuneByte);
    const torqueData = TORQUE_CURVE_PRESETS[tune.torqueIdx] ?? ENGINE_TORQUE_CURVE;
    const steerData = STEER_CURVE_PRESETS[tune.steerIdx] ?? STEER_ANGLE_CURVE;
    const lngParams = TRACTION_MAGIC_PRESETS[tune.gripIdx] ?? LONGITUDINAL_MAGIC_FORMULA;
    const lngSlipData = tune.gripIdx === 0 ? PACEJKA_LNG_SLIP_CURVE : sampleMagicFormula(lngParams, 1);
    const latSlipData =
        tune.gripIdx === 0
            ? PACEJKA_LAT_SLIP_CURVE
            : sampleMagicFormula(
                  {
                      B: LATERAL_MAGIC_FORMULA.B * (GRIP_FACTORS[tune.gripIdx] ?? 1.0),
                      C: LATERAL_MAGIC_FORMULA.C,
                      E: LATERAL_MAGIC_FORMULA.E,
                  },
                  Math.PI / 2,
              );

    return {
        byte: tuneByte & 0xff,
        tune,
        torqueData,
        steerData,
        lngSlipData,
        latSlipData,
        torqueLut: bakeCurveLUT(torqueData.points as CurvePoint[], torqueData.samples ?? 64),
        steerLut: bakeCurveLUT(steerData.points as CurvePoint[], steerData.samples ?? 64),
        lngSlipLut: bakeCurveLUT(lngSlipData.points as CurvePoint[], lngSlipData.samples ?? 128),
        latSlipLut: bakeCurveLUT(latSlipData.points as CurvePoint[], latSlipData.samples ?? 128),
        gripFactor: GRIP_FACTORS[tune.gripIdx] ?? 1.0,
    };
}
