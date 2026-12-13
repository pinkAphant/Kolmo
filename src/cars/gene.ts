export type CarArchetypeId = "pickup" | "sedan";
export type CarDrivetrainId = "rwd" | "fwd" | "awd";
export type CarWheelPresetId = "steelie" | "five-spoke" | "turbofan" | "beadlock";
export type CarFinishId = "cad-harlequin" | "matte-primer" | "flat-matte" | "factory-gloss";

export interface GenePaintPaletteSlot {
    readonly finish: CarFinishId;
    readonly bodyColorHex: string;
    readonly label: string;
}

export const GENE_PAINT_PALETTE: readonly GenePaintPaletteSlot[] = [
    { finish: "cad-harlequin", bodyColorHex: "#d97706", label: "Harlequin CAD" },
    { finish: "matte-primer", bodyColorHex: "#7a808a", label: "Matte Primer" },
    { finish: "flat-matte", bodyColorHex: "#c63a2b", label: "Signal Red" },
    { finish: "factory-gloss", bodyColorHex: "#2563eb", label: "Gloss Blue" },
    { finish: "factory-gloss", bodyColorHex: "#d8c3a5", label: "Sand Hyper" },
    { finish: "factory-gloss", bodyColorHex: "#14532d", label: "Racing Green" },
    { finish: "factory-gloss", bodyColorHex: "#f59e0b", label: "Signal Amber" },
    { finish: "flat-matte", bodyColorHex: "#ea580c", label: "Baja Orange" },
    { finish: "factory-gloss", bodyColorHex: "#e4e4e7", label: "Chalk White" },
    { finish: "factory-gloss", bodyColorHex: "#27272a", label: "Asphalt Stealth" },
    { finish: "factory-gloss", bodyColorHex: "#dc2626", label: "Crimson Gloss" },
    { finish: "factory-gloss", bodyColorHex: "#0891b2", label: "Teal Telemetry" },
    { finish: "matte-primer", bodyColorHex: "#4d5d53", label: "Olive Drab" },
    { finish: "flat-matte", bodyColorHex: "#eab308", label: "Taxi Yellow" },
    { finish: "flat-matte", bodyColorHex: "#38bdf8", label: "Telemetry Cyan" },
    { finish: "matte-primer", bodyColorHex: "#a8a29e", label: "Warm Putty" },
];

export const GENE_WHEELS: readonly CarWheelPresetId[] = ["steelie", "five-spoke", "turbofan", "beadlock"];

export interface KolmogorovCarBlueprint {
    readonly gene: number;
    readonly archetype: CarArchetypeId;
    readonly drivetrain: CarDrivetrainId;
    readonly dualExhaust: boolean;
    readonly paintIndex: number;
    readonly finish: CarFinishId;
    readonly bodyColorHex: string;
    readonly paintLabel: string;
    readonly wheelPreset: CarWheelPresetId;
    readonly lengthM: number;
    readonly widthM: number;
    readonly roofY: number;
    readonly beltlineY: number;
    readonly chassisBottomY: number;
    readonly hoodLenM: number;
    readonly cabLenM: number;
    readonly rearLenM: number;
    readonly backlightDeg: number;
    readonly rideHeightM: number;
    readonly tireRadiusM: number;
    readonly tireWidthM: number;
    readonly fenderFlares: boolean;
    readonly addThrusters: boolean;
}

export interface GeneFieldDesc {
    readonly shift: number;
    readonly bits: number;
    readonly scalar: boolean;
}

export const GENE_FIELDS: readonly GeneFieldDesc[] = [
    { shift: 0, bits: 1, scalar: false },
    { shift: 1, bits: 2, scalar: false },
    { shift: 3, bits: 4, scalar: false },
    { shift: 7, bits: 2, scalar: false },
    { shift: 9, bits: 3, scalar: true },
    { shift: 12, bits: 3, scalar: true },
    { shift: 15, bits: 3, scalar: true },
    { shift: 18, bits: 2, scalar: true },
    { shift: 20, bits: 2, scalar: true },
    { shift: 22, bits: 3, scalar: true },
    { shift: 25, bits: 2, scalar: true },
    { shift: 27, bits: 3, scalar: true },
    { shift: 30, bits: 1, scalar: false },
    { shift: 31, bits: 1, scalar: false },
];

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r4 = (n: number): number => Math.round(n * 10000) / 10000;

function quantizeBits(val: number, min: number, max: number, bits: number): number {
    const maxStep = (1 << bits) - 1;
    const t = Math.min(1, Math.max(0, (val - min) / (max - min)));
    return Math.round(t * maxStep) & maxStep;
}

function dequantizeExact(code: number, min: number, max: number, bits: number): number {
    const maxStep = (1 << bits) - 1;
    return min + ((code & maxStep) / maxStep) * (max - min);
}

export function unpackKolmogorovGene(gene: number): KolmogorovCarBlueprint {
    const u = gene >>> 0;
    const archetype: CarArchetypeId = (u & 1) === 1 ? "sedan" : "pickup";
    const dtCode = (u >>> 1) & 0x3;
    const drivetrain: CarDrivetrainId = dtCode === 1 ? "fwd" : dtCode >= 2 ? "awd" : "rwd";
    const dualExhaust = dtCode === 3;
    const paintIndex = (u >>> 3) & 0xf;
    const paintSlot = GENE_PAINT_PALETTE[paintIndex]!;
    const wheelPreset = GENE_WHEELS[(u >>> 7) & 0x3]!;
    const lengthM = r4(dequantizeExact((u >>> 9) & 0x7, 3.6, 6.2, 3));
    const widthM = r4(dequantizeExact((u >>> 12) & 0x7, 1.5, 2.3, 3));
    const roofY = r4(dequantizeExact((u >>> 15) & 0x7, 1.1, 2.1, 3));
    const hoodFrac = dequantizeExact((u >>> 18) & 0x3, 0.2, 0.36, 2);
    const cabFrac = dequantizeExact((u >>> 20) & 0x3, 0.26, 0.44, 2);
    const hoodLenM = r4(lengthM * hoodFrac);
    const cabLenM = r4(lengthM * cabFrac);
    const rearLenM = r4(lengthM - hoodLenM - cabLenM);
    const backlightDeg = Math.round(dequantizeExact((u >>> 22) & 0x7, 20, 90, 3));
    const rideHeightM = r4(dequantizeExact((u >>> 25) & 0x3, 0, 0.32, 2));
    const tireRadiusM = r4(dequantizeExact((u >>> 27) & 0x7, 0.24, 0.6, 3));
    const fenderFlares = ((u >>> 30) & 1) === 1;
    const addThrusters = ((u >>> 31) & 1) === 1;

    const baseBeltline = archetype === "pickup" ? 1.06 : 0.94;
    const baseBottom = archetype === "pickup" ? 0.28 : 0.2;
    const beltlineY = r2(Math.max(0.7, Math.min(baseBeltline, roofY - 0.34)));
    const chassisBottomY = r2(Math.min(baseBottom, Math.max(0.14, beltlineY - 0.52)));
    const tireWidthM = wheelPreset === "beadlock" ? 0.34 : wheelPreset === "turbofan" ? 0.32 : 0.26;

    return {
        gene: u,
        archetype,
        drivetrain,
        dualExhaust,
        paintIndex,
        finish: paintSlot.finish,
        bodyColorHex: paintSlot.bodyColorHex,
        paintLabel: paintSlot.label,
        wheelPreset,
        lengthM,
        widthM,
        roofY,
        beltlineY,
        chassisBottomY,
        hoodLenM,
        cabLenM,
        rearLenM,
        backlightDeg,
        rideHeightM,
        tireRadiusM,
        tireWidthM,
        fenderFlares,
        addThrusters,
    };
}

export function packKolmogorovGene(bp: {
    readonly archetype: CarArchetypeId;
    readonly drivetrain: CarDrivetrainId;
    readonly dualExhaust?: boolean;
    readonly paintIndex?: number;
    readonly wheelPreset: CarWheelPresetId;
    readonly lengthM: number;
    readonly widthM: number;
    readonly roofY: number;
    readonly hoodLenM: number;
    readonly cabLenM: number;
    readonly rearLenM: number;
    readonly backlightDeg: number;
    readonly rideHeightM: number;
    readonly tireRadiusM: number;
    readonly fenderFlares: boolean;
    readonly addThrusters: boolean;
}): number {
    const stationSum = Math.max(1.8, bp.hoodLenM + bp.cabLenM + bp.rearLenM);
    const hoodFrac = bp.hoodLenM / stationSum;
    const cabFrac = bp.cabLenM / stationSum;
    const archBit = bp.archetype === "sedan" ? 1 : 0;
    const dtBits = bp.drivetrain === "fwd" ? 1 : bp.drivetrain === "awd" ? (bp.dualExhaust ? 3 : 2) : 0;
    const paintBits = (bp.paintIndex ?? 0) & 0xf;
    const wheelIdx = GENE_WHEELS.indexOf(bp.wheelPreset);
    const wheelBits = (wheelIdx >= 0 ? wheelIdx : 0) & 0x3;
    const lenBits = quantizeBits(bp.lengthM, 3.6, 6.2, 3);
    const widBits = quantizeBits(bp.widthM, 1.5, 2.3, 3);
    const roofBits = quantizeBits(bp.roofY, 1.1, 2.1, 3);
    const hoodBits = quantizeBits(hoodFrac, 0.2, 0.36, 2);
    const cabBits = quantizeBits(cabFrac, 0.26, 0.44, 2);
    const backBits = quantizeBits(bp.backlightDeg, 20, 90, 3);
    const liftBits = quantizeBits(bp.rideHeightM, 0, 0.32, 2);
    const tireBits = quantizeBits(bp.tireRadiusM, 0.24, 0.6, 3);
    const flareBit = bp.fenderFlares ? 1 : 0;
    const boostBit = bp.addThrusters ? 1 : 0;

    return (
        (archBit |
            (dtBits << 1) |
            (paintBits << 3) |
            (wheelBits << 7) |
            (lenBits << 9) |
            (widBits << 12) |
            (roofBits << 15) |
            (hoodBits << 18) |
            (cabBits << 20) |
            (backBits << 22) |
            (liftBits << 25) |
            (tireBits << 27) |
            (flareBit << 30) |
            (boostBit << 31)) >>>
        0
    );
}

export function formatKolmogorovGene(gene: number): string {
    return `0x${(gene >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
}

export function parseKolmogorovGene(input: string | number): number | null {
    if (typeof input === "number") {
        if (!Number.isFinite(input)) return null;
        return Math.trunc(input) >>> 0;
    }
    const trimmed = input.trim();
    if (!trimmed) return null;
    const hexMatch = /^(?:0x)?([0-9a-fA-F]{1,8})$/.exec(trimmed);
    if (hexMatch) {
        return Number.parseInt(hexMatch[1]!, 16) >>> 0;
    }
    if (/^\d+$/.test(trimmed)) {
        const dec = Number(trimmed);
        if (Number.isInteger(dec) && dec >= 0 && dec <= 0xffffffff) {
            return dec >>> 0;
        }
    }
    return null;
}

export function describeKolmogorovGene(gene: number): string {
    const bp = unpackKolmogorovGene(gene);
    const boost = bp.addThrusters ? " + 6DOF Boost" : "";
    const flares = bp.fenderFlares ? " Widebody" : "";
    return `${bp.paintLabel}${flares} ${bp.archetype.toUpperCase()} · ${bp.drivetrain.toUpperCase()} · ${bp.lengthM.toFixed(1)}×${bp.widthM.toFixed(1)}m · R${Math.round(bp.tireRadiusM * 100)}cm${boost}`;
}
