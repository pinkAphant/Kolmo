import * as THREE from "three";
import {
    buildCanonicalSiHumanoidSkeleton,
    nasalBridgeLayout,
    stampCanonicalPersonSockets,
    type BuiltHumanoidSkeleton,
} from "./skeleton.ts";
import {
    computePersonAnthropometrics,
    resolvePersonRecipe,
    type PersonAnthropometrics,
    type PersonRecipe,
} from "./types.ts";

/** 16-sided torso ring (`0 = +Z` front, `4 = +X` left, `8 = -Z` back, `12 = -X` right). */
const TORSO_SIDES = 16;
const TORSO_ANGLES = Array.from({ length: TORSO_SIDES }, (_, i) => (i / TORSO_SIDES) * Math.PI * 2);

/** 10-sided leg cross-sections matched 1:1 to the split 16-sided groin loop (`9` outer + `1` medial perineum vertex). */
const LEFT_LEG_ANGLES = [0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5, 180, 270].map((deg) => (deg * Math.PI) / 180);
const RIGHT_LEG_ANGLES = [0, 90, 180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5].map((deg) => (deg * Math.PI) / 180);

/**
 * 10-sided arm cross-section angles matched 1:1 to the 10-vertex shoulder socket loop:
 * Index `0` = top-front (`+Y, +Z`), `1..5` = bottom arc (`+Z -> -Y -> -Z`), `6..9` = top arc (`-Z -> +Y -> +Z`).
 */
const ARM_LOCAL_YZ: ReadonlyArray<readonly [number, number]> = [
    [0.62, 0.78],   // 0: dorsal-front (+Y, +Z) -> clavChest[2 / 14]
    [-0.62, 0.78],  // 1: palmar-front (-Y, +Z) -> underChest[2 / 14]
    [-0.92, 0.38],  // 2: palmar-front-mid      -> underChest[3 / 13]
    [-1.0, 0.0],    // 3: pure palmar (-Y)      -> underChest[4 / 12]
    [-0.92, -0.38], // 4: palmar-back-mid       -> underChest[5 / 11]
    [-0.62, -0.78], // 5: palmar-back (-Y, -Z)  -> underChest[6 / 10]
    [0.62, -0.78],  // 6: dorsal-back (+Y, -Z)  -> clavChest[6 / 10]
    [0.92, -0.38],  // 7: dorsal-back-mid       -> clavChest[5 / 11]
    [1.0, 0.0],     // 8: pure dorsal (+Y)      -> clavChest[4 / 12]
    [0.92, 0.38],   // 9: dorsal-front-mid      -> clavChest[3 / 13]
];

interface TorsoRingSpec {
    readonly y: number;
    readonly z?: number;
    readonly rx: number;
    readonly rz: number;
    readonly color: THREE.Color;
    /** Optional superellipse power (`1 = ellipse`, `< 1 = squarer anatomical ribcage/pelvis`). */
    readonly roundPower?: number;
    /** Optional front (`+Z`) vs back (`-Z`) depth asymmetry (`> 1` deepens chest, `< 1` flattens upper back). */
    readonly frontScaleZ?: number;
    readonly backScaleZ?: number;
    readonly yOffsets?: Readonly<Partial<Record<number, number>>>;
    readonly xOverrides?: Readonly<Partial<Record<number, number>>>;
    readonly zOffsets?: Readonly<Partial<Record<number, number>>>;
}

function signedPow(v: number, p: number): number {
    return Math.sign(v) * Math.pow(Math.abs(v), p);
}

class ManifoldBodyBuilder {
    readonly positions: number[] = [];
    readonly colors: number[] = [];
    readonly indices: number[] = [];

    vertex(x: number, y: number, z: number, color: THREE.Color): number {
        const index = this.positions.length / 3;
        this.positions.push(x, y, z);
        this.colors.push(color.r, color.g, color.b);
        return index;
    }

    addQuad(a: number, b: number, c: number, d: number): void {
        this.indices.push(a, b, d, b, c, d);
    }

    addTorsoRing(spec: TorsoRingSpec): number[] {
        const ring: number[] = [];
        const p = spec.roundPower ?? 1.0;
        const fz = spec.frontScaleZ ?? 1.0;
        const bz = spec.backScaleZ ?? 1.0;
        for (let i = 0; i < TORSO_SIDES; i++) {
            const theta = TORSO_ANGLES[i]!;
            const sx = signedPow(Math.sin(theta), p);
            const czRaw = signedPow(Math.cos(theta), p);
            const zScale = czRaw >= 0 ? fz : bz;
            const x = spec.xOverrides?.[i] ?? sx * spec.rx;
            const y = spec.y + (spec.yOffsets?.[i] ?? 0);
            const z = (spec.z ?? 0) + czRaw * spec.rz * zScale + (spec.zOffsets?.[i] ?? 0);
            ring.push(this.vertex(x, y, z, spec.color));
        }
        return ring;
    }

    bridgeClosedRings(lower: readonly number[], upper: readonly number[]): void {
        const n = lower.length;
        for (let i = 0; i < n; i++) {
            const next = (i + 1) % n;
            this.addQuad(lower[i]!, lower[next]!, upper[next]!, upper[i]!);
        }
    }

    capRing(ring: readonly number[], cx: number, cy: number, cz: number, color: THREE.Color, flip = false): void {
        const center = this.vertex(cx, cy, cz, color);
        const n = ring.length;
        for (let i = 0; i < n; i++) {
            const next = (i + 1) % n;
            if (flip) this.indices.push(center, ring[next]!, ring[i]!);
            else this.indices.push(center, ring[i]!, ring[next]!);
        }
    }

    addBeveledRelief(
        cx: number,
        cy: number,
        cz: number,
        w: number,
        h: number,
        d: number,
        color: THREE.Color,
        sides = 8,
        tiltZ = 0,
    ): void {
        const hx = w * 0.5;
        const hy = h * 0.5;
        const hz = d * 0.5;
        const cosT = Math.cos(tiltZ);
        const sinT = Math.sin(tiltZ);
        const makeRing = (zOff: number, scaleXY: number): number[] => {
            const ring: number[] = [];
            for (let i = 0; i < sides; i++) {
                const phi = ((i + 0.5) / sides) * Math.PI * 2;
                const lx = Math.cos(phi) * hx * scaleXY;
                const ly = Math.sin(phi) * hy * scaleXY;
                const rx = lx * cosT - ly * sinT;
                const ry = lx * sinT + ly * cosT;
                ring.push(this.vertex(cx + rx, cy + ry, cz + zOff, color));
            }
            return ring;
        };
        const back = makeRing(-hz, 0.96);
        const mid = makeRing(hz * 0.35, 1.0);
        const front = makeRing(hz, 0.68);
        this.capRing(back, cx, cy, cz - hz, color, true);
        this.bridgeClosedRings(back, mid);
        this.bridgeClosedRings(mid, front);
        this.capRing(front, cx, cy, cz + hz, color, false);
    }

    addNasalBridge(
        cx: number,
        cy: number,
        cz: number,
        w: number,
        h: number,
        d: number,
        color: THREE.Color,
    ): void {
        const hx = w * 0.5;
        const hy = h * 0.5;
        const hz = d * 0.5;
        const makeNoseRing = (zOff: number, topHalfW: number, botHalfW: number, yTop: number, yBot: number): number[] => [
            this.vertex(cx + botHalfW, cy + yBot, cz + zOff, color),
            this.vertex(cx + topHalfW, cy + yTop, cz + zOff, color),
            this.vertex(cx - topHalfW, cy + yTop, cz + zOff, color),
            this.vertex(cx - botHalfW, cy + yBot, cz + zOff, color),
        ];
        const base = makeNoseRing(-hz, hx * 0.65, hx * 1.05, hy, -hy);
        const bridge = makeNoseRing(hz * 0.35, hx * 0.45, hx * 0.9, hy * 0.72, -hy * 0.88);
        const tip = makeNoseRing(hz, hx * 0.28, hx * 0.52, -hy * 0.05, -hy * 0.65);
        this.capRing(base, cx, cy, cz - hz, color, true);
        this.bridgeClosedRings(base, bridge);
        this.bridgeClosedRings(bridge, tip);
        this.capRing(tip, cx, cy - hy * 0.35, cz + hz, color, false);
    }

    geometry(): THREE.BufferGeometry {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
        geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
        geometry.setIndex(this.indices);
        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        return geometry;
    }
}

export interface AnatomicalBodyGeometryOptions {
    readonly stylized?: boolean;
    readonly includeHead?: boolean;
    readonly includeHands?: boolean;
    readonly shirtColor?: string;
    readonly pantsColor?: string;
    readonly shoeColor?: string;
}

/**
 * Builds the watertight, sculpted 16-ring torso + 10-sided limbs + 5-finger articulated VRM humanoid mesh
 * in `[1, 1, 1]` SI meters (`minY = 0`, `maxY = heightM`).
 *
 * Topology is 100% invariant across all `PersonRecipe` values for fixed `(includeHead, includeHands, stylized)`,
 * enabling exact 3-archetype `morphAttributes.position` and zero-GC slider interpolation.
 */
export function buildAnatomicalBodyGeometry(
    recipe: PersonRecipe,
    m: PersonAnthropometrics,
    options?: AnatomicalBodyGeometryOptions,
): THREE.BufferGeometry {
    const includeHead = options?.includeHead ?? true;
    const includeHands = options?.includeHands ?? true;
    const stylized = (options?.stylized ?? true) && includeHead;
    const h = m.heightM;
    const builder = new ManifoldBodyBuilder();
    const skin = new THREE.Color(recipe.skinColor);
    const hair = new THREE.Color(recipe.hairColor);
    const eyeWhite = new THREE.Color(0xf7f3e8);
    const eyes = new THREE.Color(0x172038);
    const mouth = new THREE.Color(0x7f3f4d);
    const baseUnder = options?.pantsColor ? new THREE.Color(options.pantsColor) : skin.clone().multiplyScalar(0.88);
    const torsoColor = options?.shirtColor ? new THREE.Color(options.shirtColor) : skin;
    const shoes = options?.shoeColor ? new THREE.Color(options.shoeColor) : new THREE.Color(0x27324a);
    const crownColor = stylized ? hair : skin;

    const shoulderY = m.chestY + (m.neckY - m.chestY) * 0.87;
    const muscle = m.muscle;
    const armR = 0.044 * h * Math.pow(muscle, 0.75);
    const underarmY = shoulderY - armR * 0.92;
    const clavicleY = shoulderY + armR * 0.92;
    const groinY = m.pelvisY - 0.064 * h;

    // 1. Pelvis -> Waist -> Ribcage -> Pectorals -> Shoulders -> Neck (16-sided anatomical rings)
    const groinRing = builder.addTorsoRing({
        y: groinY + 0.008 * h,
        rx: m.hipHalfWidth * 1.62,
        rz: 0.064 * h * m.waistDepth,
        roundPower: 0.88,
        backScaleZ: 1.14,
        color: baseUnder,
        yOffsets: { 0: -0.005 * h, 8: -0.004 * h },
    });
    const groinMid = builder.vertex(0, groinY - 0.006 * h, -0.003 * h, baseUnder);

    const glutePelvis = builder.addTorsoRing({
        y: m.pelvisY + 0.008 * h,
        rx: m.hipHalfWidth * 1.78,
        rz: 0.075 * h * m.waistDepth,
        roundPower: 0.86,
        frontScaleZ: 0.92,
        backScaleZ: 1.24,
        color: baseUnder,
    });
    const iliacCrest = builder.addTorsoRing({
        y: m.pelvisY + (m.spineY - m.pelvisY) * 0.52,
        rx: m.hipHalfWidth * 1.64,
        rz: 0.069 * h * m.waistDepth,
        roundPower: 0.88,
        frontScaleZ: 0.95,
        backScaleZ: 1.08,
        color: baseUnder,
    });
    const waistLower = builder.addTorsoRing({
        y: m.spineY - 0.003 * h,
        rx: m.hipHalfWidth * 1.44 * Math.pow(m.waistDepth, 0.85),
        rz: 0.063 * h * m.waistDepth,
        roundPower: 0.9,
        color: options?.pantsColor ? baseUnder : skin,
    });
    const waistUpper = builder.addTorsoRing({
        y: m.spineY + 0.018 * h,
        rx: m.hipHalfWidth * 1.46 * Math.pow(m.waistDepth, 0.85),
        rz: 0.065 * h * m.waistDepth,
        roundPower: 0.9,
        color: torsoColor,
    });
    const lowerRibs = builder.addTorsoRing({
        y: m.spineY + (m.chestY - m.spineY) * 0.54,
        rx: (m.hipHalfWidth * 1.46 * 0.45 + m.shoulderHalfWidth * 0.78 * 0.55),
        rz: 0.074 * h * m.chestDepth,
        roundPower: 0.86,
        frontScaleZ: 1.05,
        backScaleZ: 0.98,
        color: torsoColor,
    });

    const effChestL = recipe.chestLeft;
    const effChestR = recipe.linkChestLR ? effChestL : recipe.chestRight;
    const dzChestL = (effChestL - 0.5) * 0.046 * h;
    const dzChestR = (effChestR - 0.5) * 0.046 * h;
    const dzSternum = 0.5 * (dzChestL + dzChestR) * 0.48;

    const midChest = builder.addTorsoRing({
        y: m.chestY,
        rx: m.shoulderHalfWidth * 0.82,
        rz: 0.082 * h * m.chestDepth,
        roundPower: 0.85,
        frontScaleZ: 1.08,
        backScaleZ: 0.96,
        color: torsoColor,
        zOffsets: {
            0: dzSternum,
            1: dzChestL * 0.82,
            2: dzChestL,
            3: dzChestL * 0.42,
            13: dzChestR * 0.42,
            14: dzChestR,
            15: dzChestR * 0.82,
        },
    });

    const socketX = m.shoulderHalfWidth * 0.9;
    const armholeXOverrides: Partial<Record<number, number>> = {
        2: socketX * 0.92,
        3: socketX * 0.97,
        4: socketX,
        5: socketX * 0.97,
        6: socketX * 0.92,
        10: -socketX * 0.92,
        11: -socketX * 0.97,
        12: -socketX,
        13: -socketX * 0.97,
        14: -socketX * 0.92,
    };

    const underChest = builder.addTorsoRing({
        y: underarmY,
        rx: m.shoulderHalfWidth * 0.9,
        rz: 0.073 * h * m.chestDepth,
        roundPower: 0.88,
        color: torsoColor,
        yOffsets: {
            2: armR * 0.32,
            3: armR * 0.08,
            5: armR * 0.08,
            6: armR * 0.32,
            10: armR * 0.32,
            11: armR * 0.08,
            13: armR * 0.08,
            14: armR * 0.32,
        },
        xOverrides: armholeXOverrides,
        zOffsets: {
            0: dzSternum * 0.52,
            1: dzChestL * 0.48,
            2: dzChestL * 0.55,
            14: dzChestR * 0.55,
            15: dzChestR * 0.48,
        },
    });

    const clavChest = builder.addTorsoRing({
        y: clavicleY,
        rx: m.shoulderHalfWidth * 0.86,
        rz: 0.062 * h * m.chestDepth,
        roundPower: 0.9,
        color: torsoColor,
        yOffsets: {
            0: 0.006 * h,
            2: -armR * 0.32,
            3: -armR * 0.08,
            5: -armR * 0.08,
            6: -armR * 0.32,
            8: 0.01 * h,
            10: -armR * 0.32,
            11: -armR * 0.08,
            13: -armR * 0.08,
            14: -armR * 0.32,
        },
        xOverrides: armholeXOverrides,
    });

    builder.bridgeClosedRings(groinRing, glutePelvis);
    builder.bridgeClosedRings(glutePelvis, iliacCrest);
    builder.bridgeClosedRings(iliacCrest, waistLower);
    builder.bridgeClosedRings(waistLower, waistUpper);
    builder.bridgeClosedRings(waistUpper, lowerRibs);
    builder.bridgeClosedRings(lowerRibs, midChest);
    builder.bridgeClosedRings(midChest, underChest);

    // Front chest bridge across sternum (`14 -> 15 -> 0 -> 1 -> 2`) and upper-back bridge (`6 -> 7 -> 8 -> 9 -> 10`)
    for (const i of [14, 15, 0, 1, 6, 7, 8, 9]) {
        const next = (i + 1) % TORSO_SIDES;
        builder.addQuad(underChest[i]!, underChest[next]!, clavChest[next]!, clavChest[i]!);
    }

    const trapSlope = builder.addTorsoRing({
        y: (clavicleY + m.neckY) * 0.52,
        rx: m.shoulderHalfWidth * 0.52,
        rz: 0.052 * h * Math.sqrt(m.chestDepth),
        color: torsoColor,
    });
    const collarBase = builder.addTorsoRing({
        y: m.neckY - 0.012 * h,
        rx: 0.044 * h,
        rz: 0.045 * h,
        color: torsoColor,
    });
    const neckSkinBase = builder.addTorsoRing({
        y: m.neckY - 0.008 * h,
        rx: 0.037 * h,
        rz: 0.039 * h,
        z: 0.002 * h,
        color: skin,
    });
    const neckTop = builder.addTorsoRing({
        y: m.neckY + 0.018 * h,
        rx: 0.034 * h,
        rz: 0.036 * h,
        z: 0.005 * h,
        color: skin,
    });

    builder.bridgeClosedRings(clavChest, trapSlope);
    builder.bridgeClosedRings(trapSlope, collarBase);
    builder.bridgeClosedRings(collarBase, neckSkinBase);
    builder.bridgeClosedRings(neckSkinBase, neckTop);

    const crownRadiusM = 0.038 * h;
    if (includeHead) {
        const chinJawRing = builder.addTorsoRing({
            y: 0.864 * h,
            rx: 0.049 * h,
            rz: 0.056 * h,
            z: 0.008 * h,
            frontScaleZ: 1.08,
            backScaleZ: 0.92,
            color: skin,
        });
        const cheekRing = builder.addTorsoRing({
            y: 0.902 * h,
            rx: 0.064 * h,
            rz: 0.069 * h,
            z: 0.004 * h,
            color: skin,
        });
        const templeBrowRing = builder.addTorsoRing({
            y: 0.942 * h,
            rx: 0.066 * h,
            rz: 0.071 * h,
            z: 0.001 * h,
            color: crownColor,
        });
        const upperHeadRing = builder.addTorsoRing({
            y: 0.978 * h,
            rx: 0.054 * h,
            rz: 0.058 * h,
            color: crownColor,
        });
        const crownRing = builder.addTorsoRing({
            y: h,
            rx: crownRadiusM,
            rz: 0.041 * h,
            color: crownColor,
        });
        builder.bridgeClosedRings(neckTop, chinJawRing);
        builder.bridgeClosedRings(chinJawRing, cheekRing);
        builder.bridgeClosedRings(cheekRing, templeBrowRing);
        builder.bridgeClosedRings(templeBrowRing, upperHeadRing);
        builder.bridgeClosedRings(upperHeadRing, crownRing);
        builder.capRing(crownRing, 0, h, 0, crownColor, false);
    } else {
        // Sealed watertight neck socket cap right at `head` joint height
        builder.capRing(neckTop, 0, m.neckY + 0.02 * h, 0.005 * h, skin, false);
    }

    // 2. Sculpted 10-Sided Arms + Articulated 5-Finger VRM Hands (or sealed wrist cuffs when `includeHands === false`)
    const addArmRing = (
        x: number,
        cy: number,
        ry: number,
        rz: number,
        color: THREE.Color,
        cz = 0,
        isLeft = true,
    ): number[] => {
        const ring: number[] = [];
        // Left arm extrudes toward +X; Right arm extrudes toward -X, so reverse loop traversal for outward winding
        const order = isLeft ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] : [0, 9, 8, 7, 6, 5, 4, 3, 2, 1];
        for (const k of order) {
            const [uy, uz] = ARM_LOCAL_YZ[k]!;
            ring.push(builder.vertex(x, cy + uy * ry, cz + uz * rz, color));
        }
        return ring;
    };

    const addFingerQuadRing = (
        x: number,
        cy: number,
        cz: number,
        hy: number,
        hz: number,
        color: THREE.Color,
        isLeft: boolean,
    ): [number, number, number, number] => {
        // Quad order `[topFront, botFront, botBack, topBack]` for Left (+X); reversed `[topFront, topBack, botBack, botFront]` for Right (-X)
        if (isLeft) {
            return [
                builder.vertex(x, cy + hy, cz + hz, color),
                builder.vertex(x, cy - hy, cz + hz, color),
                builder.vertex(x, cy - hy, cz - hz, color),
                builder.vertex(x, cy + hy, cz - hz, color),
            ];
        }
        return [
            builder.vertex(x, cy + hy, cz + hz, color),
            builder.vertex(x, cy + hy, cz - hz, color),
            builder.vertex(x, cy - hy, cz - hz, color),
            builder.vertex(x, cy - hy, cz + hz, color),
        ];
    };

    for (const isLeft of [true, false]) {
        const sign = isLeft ? 1 : -1;
        const shoulderSocket = isLeft
            ? [
                  clavChest[2]!,
                  underChest[2]!,
                  underChest[3]!,
                  underChest[4]!,
                  underChest[5]!,
                  underChest[6]!,
                  clavChest[6]!,
                  clavChest[5]!,
                  clavChest[4]!,
                  clavChest[3]!,
              ]
            : [
                  clavChest[14]!,
                  clavChest[13]!,
                  clavChest[12]!,
                  clavChest[11]!,
                  clavChest[10]!,
                  underChest[10]!,
                  underChest[11]!,
                  underChest[12]!,
                  underChest[13]!,
                  underChest[14]!,
              ];

        const shoulderX = sign * m.shoulderHalfWidth;
        const elbowX = shoulderX + sign * m.upperArmLen;
        const wristX = elbowX + sign * m.lowerArmLen;
        const mArm = Math.pow(muscle, 0.8);

        const deltoid = addArmRing(shoulderX + sign * 0.024 * h, shoulderY + 0.003 * h, 0.044 * h * mArm, 0.042 * h * mArm, torsoColor, 0, isLeft);
        const bicepMid = addArmRing(shoulderX + sign * m.upperArmLen * 0.48, shoulderY, 0.038 * h * mArm, 0.036 * h * mArm, skin, 0.001 * h, isLeft);
        const elbow = addArmRing(elbowX, shoulderY, 0.031 * h * Math.sqrt(mArm), 0.032 * h * Math.sqrt(mArm), skin, -0.002 * h, isLeft);
        const forearmBelly = addArmRing(elbowX + sign * m.lowerArmLen * 0.32, shoulderY, 0.033 * h * mArm, 0.031 * h * mArm, skin, 0, isLeft);
        const forearmLower = addArmRing(elbowX + sign * m.lowerArmLen * 0.72, shoulderY, 0.025 * h, 0.025 * h, skin, 0, isLeft);
        const wrist = addArmRing(wristX, shoulderY, 0.019 * h, 0.024 * h, skin, 0, isLeft);

        builder.bridgeClosedRings(shoulderSocket, deltoid);
        builder.bridgeClosedRings(deltoid, bicepMid);
        builder.bridgeClosedRings(bicepMid, elbow);
        builder.bridgeClosedRings(elbow, forearmBelly);
        builder.bridgeClosedRings(forearmBelly, forearmLower);
        builder.bridgeClosedRings(forearmLower, wrist);

        if (!includeHands) {
            builder.capRing(wrist, wristX + sign * 0.003 * h, shoulderY, 0, skin, false);
            continue;
        }

        // Palm + 5 Articulated VRM Fingers aligned directly to `buildCanonicalSiHumanoidSkeleton` phalanx bones
        const palmBaseX = wristX + sign * 0.011 * h;
        const knuckleX = wristX + sign * 0.031 * h;
        const palmBase = addArmRing(palmBaseX, shoulderY, 0.014 * h, 0.026 * h, skin, 0.001 * h, isLeft);
        const knuckleRing = addArmRing(knuckleX, shoulderY, 0.012 * h, 0.024 * h, skin, 0.001 * h, isLeft);

        builder.bridgeClosedRings(wrist, palmBase);

        // Leave radial (+Z) quad open between `palmBase` and `knuckleRing` for the 3-phalanx Thumb!
        // On `isLeft`, radial (+Z) edge is `i = 0 (0 -> 1)`. On `!isLeft`, radial (+Z) edge is `i = 9 (9 -> 0)`.
        const thumbEdgeIdx = isLeft ? 0 : 9;
        for (let i = 0; i < 10; i++) {
            if (i === thumbEdgeIdx) continue;
            const next = (i + 1) % 10;
            builder.addQuad(palmBase[i]!, palmBase[next]!, knuckleRing[next]!, knuckleRing[i]!);
        }

        // Thumb root quad with outward winding toward radial +Z / distal
        const thumbRootQuad: [number, number, number, number] = isLeft
            ? [knuckleRing[0]!, palmBase[0]!, palmBase[1]!, knuckleRing[1]!]
            : [palmBase[0]!, knuckleRing[0]!, knuckleRing[9]!, palmBase[9]!];

        const thumbSeg = 0.0125 * h;
        const tBaseX = wristX + sign * 0.014 * h;
        const tP1 = addFingerQuadRing(tBaseX + sign * thumbSeg * 0.65, shoulderY - 0.004 * h, 0.025 * h, 0.007 * h, 0.0075 * h, skin, isLeft);
        const tP2 = addFingerQuadRing(tBaseX + sign * thumbSeg * 1.45, shoulderY - 0.006 * h, 0.032 * h, 0.006 * h, 0.0065 * h, skin, isLeft);
        const tP3 = addFingerQuadRing(tBaseX + sign * thumbSeg * 2.15, shoulderY - 0.007 * h, 0.036 * h, 0.0048 * h, 0.0052 * h, skin, isLeft);
        builder.bridgeClosedRings(thumbRootQuad, tP1);
        builder.bridgeClosedRings(tP1, tP2);
        builder.bridgeClosedRings(tP2, tP3);
        builder.capRing(tP3, tBaseX + sign * thumbSeg * 2.35, shoulderY - 0.007 * h, 0.037 * h, skin, false);

        // Split the 10-sided distal `knuckleRing` cleanly into 4 articulated finger quads (Index, Middle, Ring, Little)
        // Left `knuckleRing`: dorsal = `[0, 9, 8, 7, 6]`, palmar = `[1, 2, 3, 4, 5]`
        // Right `knuckleRing`: dorsal = `[0, 1, 2, 3, 4]`, palmar = `[9, 8, 7, 6, 5]`
        const fingerQuads: ReadonlyArray<readonly [number, number, number, number]> = isLeft
            ? [
                  [knuckleRing[0]!, knuckleRing[1]!, knuckleRing[2]!, knuckleRing[9]!], // Index
                  [knuckleRing[9]!, knuckleRing[2]!, knuckleRing[3]!, knuckleRing[8]!], // Middle
                  [knuckleRing[8]!, knuckleRing[3]!, knuckleRing[4]!, knuckleRing[7]!], // Ring
                  [knuckleRing[7]!, knuckleRing[4]!, knuckleRing[5]!, knuckleRing[6]!], // Little
              ]
            : [
                  [knuckleRing[0]!, knuckleRing[1]!, knuckleRing[8]!, knuckleRing[9]!], // Index
                  [knuckleRing[1]!, knuckleRing[2]!, knuckleRing[7]!, knuckleRing[8]!], // Middle
                  [knuckleRing[2]!, knuckleRing[3]!, knuckleRing[6]!, knuckleRing[7]!], // Ring
                  [knuckleRing[3]!, knuckleRing[4]!, knuckleRing[5]!, knuckleRing[6]!], // Little
              ];

        const fingerDefs: ReadonlyArray<readonly [number, number, number]> = [
            [0.0137 * h, 0.0137 * h, 0.0046 * h],   // Index (z, segLen, halfZ)
            [0.0046 * h, 0.0148 * h, 0.0048 * h],   // Middle
            [-0.0046 * h, 0.0137 * h, 0.0046 * h],  // Ring
            [-0.0125 * h, 0.0108 * h, 0.0041 * h],  // Little
        ];

        for (let fi = 0; fi < 4; fi++) {
            const baseQuad = fingerQuads[fi]!;
            const [fz, seg, hz] = fingerDefs[fi]!;
            const p1X = knuckleX + sign * seg;
            const p2X = p1X + sign * seg * 0.85;
            const p3X = p2X + sign * seg * 0.72;
            const r1 = addFingerQuadRing(p1X, shoulderY, fz, 0.0056 * h, hz, skin, isLeft);
            const r2 = addFingerQuadRing(p2X, shoulderY - 0.0008 * h, fz, 0.0049 * h, hz * 0.9, skin, isLeft);
            const r3 = addFingerQuadRing(p3X, shoulderY - 0.0015 * h, fz, 0.004 * h, hz * 0.78, skin, isLeft);
            builder.bridgeClosedRings(baseQuad, r1);
            builder.bridgeClosedRings(r1, r2);
            builder.bridgeClosedRings(r2, r3);
            builder.capRing(r3, p3X + sign * 0.003 * h, shoulderY - 0.0015 * h, fz, skin, false);
        }
    }

    // 3. Sculpted 10-Sided Anatomical Legs & Feet
    const addLegRing = (
        cx: number,
        y: number,
        cz: number,
        rx: number,
        rz: number,
        color: THREE.Color,
        angles: readonly number[],
    ): number[] => {
        const ring: number[] = [];
        for (const theta of angles) {
            ring.push(builder.vertex(cx + Math.sin(theta) * rx, y, cz + Math.cos(theta) * rz, color));
        }
        return ring;
    };

    const thighColor = options?.pantsColor ? baseUnder : skin;
    const mLeg = Math.pow(muscle, 0.82);
    for (const isLeft of [true, false]) {
        const sign = isLeft ? 1 : -1;
        const hipX = sign * m.hipHalfWidth;
        const kneeY = m.pelvisY - m.thighLen;
        const angles = isLeft ? LEFT_LEG_ANGLES : RIGHT_LEG_ANGLES;
        const hipSocketLoop = isLeft
            ? [
                  groinRing[0]!,
                  groinRing[1]!,
                  groinRing[2]!,
                  groinRing[3]!,
                  groinRing[4]!,
                  groinRing[5]!,
                  groinRing[6]!,
                  groinRing[7]!,
                  groinRing[8]!,
                  groinMid,
              ]
            : [
                  groinRing[0]!,
                  groinMid,
                  groinRing[8]!,
                  groinRing[9]!,
                  groinRing[10]!,
                  groinRing[11]!,
                  groinRing[12]!,
                  groinRing[13]!,
                  groinRing[14]!,
                  groinRing[15]!,
              ];

        const upperThigh = addLegRing(hipX, m.pelvisY - m.thighLen * 0.22, -0.002 * h, 0.062 * h * mLeg, 0.062 * h * mLeg, thighColor, angles);
        const midThigh = addLegRing(hipX, m.pelvisY - m.thighLen * 0.54, 0.003 * h, 0.055 * h * mLeg, 0.055 * h * mLeg, thighColor, angles);
        const kneeUpper = addLegRing(hipX, kneeY + 0.018 * h, 0.004 * h, 0.043 * h * Math.sqrt(mLeg), 0.043 * h * Math.sqrt(mLeg), thighColor, angles);
        const kneeJoint = addLegRing(hipX, kneeY - 0.006 * h, 0.003 * h, 0.04 * h * Math.sqrt(mLeg), 0.041 * h * Math.sqrt(mLeg), skin, angles);
        const gastrocCalf = addLegRing(hipX, kneeY - m.shankLen * 0.34, -0.006 * h, 0.043 * h * mLeg, 0.044 * h * mLeg, skin, angles);
        const lowerShin = addLegRing(hipX, kneeY - m.shankLen * 0.72, -0.001 * h, 0.032 * h, 0.033 * h, skin, angles);
        const ankle = addLegRing(hipX, m.footHeight * 1.18, 0, 0.028 * h, 0.03 * h, skin, angles);
        const shoeCollar = addLegRing(hipX, m.footHeight * 1.06, 0.004 * h, 0.033 * h, 0.036 * h, shoes, angles);
        const instep = addLegRing(hipX, m.footHeight * 0.48, m.footLen * 0.26, 0.041 * h, m.footLen * 0.46, shoes, angles);
        const sole = addLegRing(hipX, 0, m.footLen * 0.3, 0.043 * h, m.footLen * 0.5, shoes, angles);

        builder.bridgeClosedRings(upperThigh, hipSocketLoop);
        builder.bridgeClosedRings(midThigh, upperThigh);
        builder.bridgeClosedRings(kneeUpper, midThigh);
        builder.bridgeClosedRings(kneeJoint, kneeUpper);
        builder.bridgeClosedRings(gastrocCalf, kneeJoint);
        builder.bridgeClosedRings(lowerShin, gastrocCalf);
        builder.bridgeClosedRings(ankle, lowerShin);
        builder.bridgeClosedRings(shoeCollar, ankle);
        builder.bridgeClosedRings(instep, shoeCollar);
        builder.bridgeClosedRings(sole, instep);
        builder.capRing(sole, hipX, 0, m.footLen * 0.3, shoes, true);
    }

    if (stylized) {
        for (const sign of [-1, 1]) {
            const eyeX = sign * 0.025 * h;
            builder.addBeveledRelief(eyeX, 0.916 * h, 0.069 * h, 0.019 * h, 0.014 * h, 0.008 * h, eyeWhite, 8);
            builder.addBeveledRelief(eyeX, 0.916 * h, 0.0735 * h, 0.009 * h, 0.01 * h, 0.0045 * h, eyes, 8);
            builder.addBeveledRelief(eyeX, 0.934 * h, 0.0685 * h, 0.02 * h, 0.004 * h, 0.0045 * h, hair, 6, -sign * 0.08);
        }
        const nose = nasalBridgeLayout(h);
        builder.addNasalBridge(nose.cx, nose.cy, nose.cz, nose.w, nose.h, nose.d, skin);
        builder.addBeveledRelief(0, 0.876 * h, 0.0625 * h, 0.025 * h, 0.005 * h, 0.006 * h, mouth, 6);
    }

    const geometry = builder.geometry();
    geometry.userData.features = {
        chinY: m.neckY,
        neckY: m.neckY,
        crownRadiusM,
        includeHead,
        includeHands,
        eyes: stylized ? 2 : 0,
        nose: stylized,
        mouth: stylized,
    };
    return geometry;
}

interface BoneSegment {
    readonly index: number;
    readonly side: -1 | 0 | 1;
    readonly isFinger: boolean;
    readonly a: THREE.Vector3;
    readonly b: THREE.Vector3;
}

function distanceToSegmentSq(point: THREE.Vector3, seg: BoneSegment, abScratch: THREE.Vector3, diffScratch: THREE.Vector3): number {
    abScratch.subVectors(seg.b, seg.a);
    const lenSq = abScratch.lengthSq();
    const t = lenSq < 1e-10 ? 0 : THREE.MathUtils.clamp(diffScratch.subVectors(point, seg.a).dot(abScratch) / lenSq, 0, 1);
    return diffScratch.copy(seg.a).addScaledVector(abScratch, t).distanceToSquared(point);
}

/**
 * Generates a rigged, sculpted (`flatShading: true, vertexColors: true`) `[1, 1, 1]` SI humanoid root,
 * `SkinnedMesh`, 55-bone VRM `Skeleton` (with 5-finger phalanx skinning), and canonical sockets in `< 3 ms`.
 */
export function generateRiggedScaffoldPerson(
    input?: Partial<PersonRecipe>,
    geometryOptions?: AnatomicalBodyGeometryOptions,
): {
    readonly root: THREE.Group;
    readonly mesh: THREE.SkinnedMesh;
    readonly builtSkeleton: BuiltHumanoidSkeleton;
    readonly recipe: PersonRecipe;
    readonly metrics: PersonAnthropometrics;
} {
    const recipe = resolvePersonRecipe(input);
    const metrics = computePersonAnthropometrics(recipe);
    const geometry = buildAnatomicalBodyGeometry(recipe, metrics, geometryOptions);

    const root = new THREE.Group();
    root.name = "KolmogorovPerson";
    root.scale.set(1, 1, 1);

    const builtSkeleton = buildCanonicalSiHumanoidSkeleton(root, metrics, 1, 0);
    const { bones, boneIndexMap, skeleton } = builtSkeleton;

    const segments: BoneSegment[] = [];
    const addSeg = (from: string, to: string | undefined, side: -1 | 0 | 1, isFinger = false, end?: THREE.Vector3): void => {
        const fb = bones[from];
        const tb = to ? bones[to] : undefined;
        if (!fb || (!tb && !end)) return;
        segments.push({
            index: boneIndexMap.get(fb)!,
            side,
            isFinger,
            a: fb.getWorldPosition(new THREE.Vector3()),
            b: tb ? tb.getWorldPosition(new THREE.Vector3()) : end!,
        });
    };

    addSeg("hips", "spine", 0);
    addSeg("spine", "chest", 0);
    addSeg("chest", "upperChest", 0);
    addSeg("upperChest", "neck", 0);
    addSeg("neck", "head", 0);
    addSeg("head", undefined, 0, false, new THREE.Vector3(0, metrics.heightM, 0));

    for (const side of ["left", "right"] as const) {
        const sign = side === "left" ? 1 : -1;
        addSeg(`${side}Shoulder`, `${side}UpperArm`, sign);
        addSeg(`${side}UpperArm`, `${side}LowerArm`, sign);
        addSeg(`${side}LowerArm`, `${side}ForearmRoll`, sign);
        addSeg(`${side}ForearmRoll`, `${side}Hand`, sign);
        const hand = bones[`${side}Hand`]!;
        const handPos = hand.getWorldPosition(new THREE.Vector3());
        addSeg(`${side}Hand`, undefined, sign, false, handPos.clone().add(new THREE.Vector3(sign * 0.028 * metrics.heightM, 0, 0)));
        addSeg(`${side}ThumbMetacarpal`, `${side}ThumbProximal`, sign, true);
        addSeg(`${side}ThumbProximal`, `${side}ThumbDistal`, sign, true);
        const thumbDist = bones[`${side}ThumbDistal`];
        if (thumbDist) {
            addSeg(
                `${side}ThumbDistal`,
                undefined,
                sign,
                true,
                thumbDist.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(sign * 0.009 * metrics.heightM, 0, 0.004 * metrics.heightM)),
            );
        }
        for (const fName of ["Index", "Middle", "Ring", "Little"] as const) {
            addSeg(`${side}${fName}Proximal`, `${side}${fName}Intermediate`, sign, true);
            addSeg(`${side}${fName}Intermediate`, `${side}${fName}Distal`, sign, true);
            const dist = bones[`${side}${fName}Distal`];
            if (dist) {
                addSeg(
                    `${side}${fName}Distal`,
                    undefined,
                    sign,
                    true,
                    dist.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(sign * 0.011 * metrics.heightM, 0, 0)),
                );
            }
        }
        addSeg(`${side}UpperLeg`, `${side}LowerLeg`, sign);
        addSeg(`${side}LowerLeg`, `${side}Foot`, sign);
        addSeg(`${side}Foot`, `${side}Toes`, sign);
    }

    const wristAbsX = metrics.shoulderHalfWidth + metrics.upperArmLen + metrics.lowerArmLen;
    const fingerZoneX = wristAbsX + 0.026 * metrics.heightM;

    const pos = geometry.getAttribute("position");
    const skinIndices = new Uint16Array(pos.count * 4);
    const skinWeights = new Float32Array(pos.count * 4);
    const pt = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const diff = new THREE.Vector3();
    const sideGuard = metrics.heightM * 0.008;

    for (let v = 0; v < pos.count; v++) {
        pt.fromBufferAttribute(pos, v);
        const absX = Math.abs(pt.x);
        const inHandRegion = absX >= wristAbsX - 0.005 * metrics.heightM;
        let first = segments[0]!;
        let second = segments[0]!;
        let d1 = Infinity;
        let d2 = Infinity;
        for (const seg of segments) {
            if (seg.side === 1 && pt.x < -sideGuard) continue;
            if (seg.side === -1 && pt.x > sideGuard) continue;
            if (seg.isFinger && !inHandRegion) continue;
            const d = distanceToSegmentSq(pt, seg, ab, diff);
            if (d < d1) {
                d2 = d1;
                second = first;
                d1 = d;
                first = seg;
            } else if (d < d2) {
                d2 = d;
                second = seg;
            }
        }
        // Keep finger phalanges crisp (prevent cross-finger bleed between Index and Middle)
        const falloff = absX >= fingerZoneX ? 0.00008 : 0.0012;
        const w1 = 1 / (d1 + 1e-6);
        const w2 = second === first ? 0 : 1 / (d2 + falloff);
        const sum = w1 + w2;
        skinIndices[v * 4] = first.index;
        skinIndices[v * 4 + 1] = second.index;
        skinWeights[v * 4] = w1 / sum;
        skinWeights[v * 4 + 1] = w2 / sum;
    }

    geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
    geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));

    const material = new THREE.MeshStandardMaterial({
        name: "Kolmo_PersonSkin_PBR",
        vertexColors: true,
        flatShading: true,
        roughness: 0.68,
        metalness: 0.03,
    });
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.name = "KolmoPersonBody";
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    root.add(mesh);

    stampCanonicalPersonSockets(root, bones, metrics);
    root.updateMatrixWorld(true);
    mesh.bind(skeleton, root.matrixWorld);

    return { root, mesh, builtSkeleton, recipe, metrics };
}
