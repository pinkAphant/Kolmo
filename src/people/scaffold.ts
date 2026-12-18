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

const TORSO_ANGLES = Array.from({ length: 8 }, (_, i) => (i / 8) * Math.PI * 2);
const LEFT_LEG_ANGLES = [0, 45, 90, 135, 180, 270].map((deg) => (deg * Math.PI) / 180);
const RIGHT_LEG_ANGLES = [0, 90, 180, 225, 270, 315].map((deg) => (deg * Math.PI) / 180);

interface TorsoRingSpec {
    readonly y: number;
    readonly z?: number;
    readonly rx: number;
    readonly rz: number;
    readonly color: THREE.Color;
    readonly yOffsets?: Readonly<Partial<Record<number, number>>>;
    readonly xOverrides?: Readonly<Partial<Record<number, number>>>;
    readonly zOffsets?: Readonly<Partial<Record<number, number>>>;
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
        for (let i = 0; i < 8; i++) {
            const theta = TORSO_ANGLES[i]!;
            const x = spec.xOverrides?.[i] ?? Math.sin(theta) * spec.rx;
            const y = spec.y + (spec.yOffsets?.[i] ?? 0);
            const z = (spec.z ?? 0) + Math.cos(theta) * spec.rz + (spec.zOffsets?.[i] ?? 0);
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
    readonly shirtColor?: string;
    readonly pantsColor?: string;
    readonly shoeColor?: string;
}

/**
 * Builds the watertight, faceted (`flatShading: true, vertexColors: true`) closed-loop humanoid mesh
 * (~700–1,200 triangles) in `[1, 1, 1]` SI metres (`minY = 0`, `maxY = heightM`).
 */
export function buildAnatomicalBodyGeometry(
    recipe: PersonRecipe,
    m: PersonAnthropometrics,
    options?: AnatomicalBodyGeometryOptions,
): THREE.BufferGeometry {
    const stylized = options?.stylized ?? true;
    const h = m.heightM;
    const builder = new ManifoldBodyBuilder();
    const skin = new THREE.Color(recipe.skinColor);
    const hair = new THREE.Color(recipe.hairColor);
    const eyeWhite = new THREE.Color(0xf7f3e8);
    const eyes = new THREE.Color(0x172038);
    const mouth = new THREE.Color(0x7f3f4d);
    const baseUnder = options?.pantsColor ? new THREE.Color(options.pantsColor) : skin.clone().multiplyScalar(0.86);
    const torsoColor = options?.shirtColor ? new THREE.Color(options.shirtColor) : skin;
    const shoes = options?.shoeColor ? new THREE.Color(options.shoeColor) : new THREE.Color(0x27324a);
    const crownColor = stylized ? hair : skin;

    const shoulderY = m.chestY + (m.neckY - m.chestY) * 0.87;
    const muscle = m.muscle;
    const armR = 0.045 * h * muscle;
    const underarmY = shoulderY - armR * 0.95;
    const clavicleY = shoulderY + armR * 0.95;
    const groinY = m.pelvisY - 0.066 * h;

    const groinRing = builder.addTorsoRing({
        y: groinY + 0.008 * h,
        rx: m.hipHalfWidth * 1.66,
        rz: 0.066 * h * m.waistDepth,
        color: baseUnder,
        yOffsets: { 0: -0.004 * h, 4: -0.004 * h },
    });
    const groinMid = builder.vertex(0, groinY - 0.006 * h, 0, baseUnder);
    const pelvisMid = builder.addTorsoRing({
        y: m.pelvisY + 0.025 * h,
        rx: m.hipHalfWidth * 1.74,
        rz: 0.074 * h * m.waistDepth,
        color: baseUnder,
    });
    const waistLower = builder.addTorsoRing({
        y: m.spineY - 0.004 * h,
        rx: m.hipHalfWidth * 1.48 * m.waistDepth,
        rz: 0.065 * h * m.waistDepth,
        color: options?.pantsColor ? baseUnder : skin,
    });
    const waistUpper = builder.addTorsoRing({
        y: m.spineY,
        rx: m.hipHalfWidth * 1.5 * m.waistDepth,
        rz: 0.066 * h * m.waistDepth,
        color: torsoColor,
    });
    const effChestL = recipe.chestLeft;
    const effChestR = recipe.linkChestLR ? effChestL : recipe.chestRight;
    const dzChestL = (effChestL - 0.5) * 0.044 * h;
    const dzChestR = (effChestR - 0.5) * 0.044 * h;
    const dzSternum = 0.5 * (dzChestL + dzChestR) * 0.45;
    const midChest = builder.addTorsoRing({
        y: m.chestY,
        rx: m.shoulderHalfWidth * 0.8,
        rz: 0.082 * h * m.chestDepth,
        color: torsoColor,
        zOffsets: { 0: dzSternum, 1: dzChestL, 7: dzChestR },
    });

    const socketX = m.shoulderHalfWidth * 0.88;
    const underChest = builder.addTorsoRing({
        y: underarmY,
        rx: m.shoulderHalfWidth * 0.92,
        rz: 0.072 * h * m.chestDepth,
        color: torsoColor,
        yOffsets: { 1: armR * 0.25, 3: armR * 0.25, 5: armR * 0.25, 7: armR * 0.25 },
        xOverrides: { 1: socketX * 0.94, 2: socketX, 3: socketX * 0.94, 5: -socketX * 0.94, 6: -socketX, 7: -socketX * 0.94 },
        zOffsets: { 0: dzSternum * 0.55, 1: dzChestL * 0.55, 7: dzChestR * 0.55 },
    });
    const clavChest = builder.addTorsoRing({
        y: clavicleY,
        rx: m.shoulderHalfWidth * 0.86,
        rz: 0.062 * h * m.chestDepth,
        color: torsoColor,
        yOffsets: { 0: 0.008 * h, 1: -armR * 0.25, 3: -armR * 0.25, 4: 0.012 * h, 5: -armR * 0.25, 7: -armR * 0.25 },
        xOverrides: { 1: socketX * 0.94, 2: socketX, 3: socketX * 0.94, 5: -socketX * 0.94, 6: -socketX, 7: -socketX * 0.94 },
    });

    builder.bridgeClosedRings(groinRing, pelvisMid);
    builder.bridgeClosedRings(pelvisMid, waistLower);
    builder.bridgeClosedRings(waistLower, waistUpper);
    builder.bridgeClosedRings(waistUpper, midChest);
    builder.bridgeClosedRings(midChest, underChest);

    builder.addQuad(underChest[7]!, underChest[0]!, clavChest[0]!, clavChest[7]!);
    builder.addQuad(underChest[0]!, underChest[1]!, clavChest[1]!, clavChest[0]!);
    builder.addQuad(underChest[3]!, underChest[4]!, clavChest[4]!, clavChest[3]!);
    builder.addQuad(underChest[4]!, underChest[5]!, clavChest[5]!, clavChest[4]!);

    const collarBase = builder.addTorsoRing({ y: m.neckY - 0.014 * h, rx: 0.048 * h, rz: 0.048 * h, color: torsoColor });
    const neckSkinBase = builder.addTorsoRing({ y: m.neckY - 0.01 * h, rx: 0.04 * h, rz: 0.042 * h, z: 0.002 * h, color: skin });
    const neckTop = builder.addTorsoRing({ y: m.neckY + 0.016 * h, rx: 0.036 * h, rz: 0.039 * h, z: 0.005 * h, color: skin });
    const jawRing = builder.addTorsoRing({ y: 0.865 * h, rx: 0.05 * h, rz: 0.056 * h, z: 0.006 * h, color: skin });
    const cheekRing = builder.addTorsoRing({ y: 0.902 * h, rx: 0.066 * h, rz: 0.07 * h, z: 0.003 * h, color: skin });
    const browRing = builder.addTorsoRing({ y: 0.944 * h, rx: 0.068 * h, rz: 0.071 * h, color: crownColor });
    const upperHeadRing = builder.addTorsoRing({ y: 0.98 * h, rx: 0.056 * h, rz: 0.058 * h, color: crownColor });
    const crownRadiusM = 0.038 * h;
    const crownRing = builder.addTorsoRing({ y: h, rx: crownRadiusM, rz: 0.04 * h, color: crownColor });

    builder.bridgeClosedRings(clavChest, collarBase);
    builder.bridgeClosedRings(collarBase, neckSkinBase);
    builder.bridgeClosedRings(neckSkinBase, neckTop);
    builder.bridgeClosedRings(neckTop, jawRing);
    builder.bridgeClosedRings(jawRing, cheekRing);
    builder.bridgeClosedRings(cheekRing, browRing);
    builder.bridgeClosedRings(browRing, upperHeadRing);
    builder.bridgeClosedRings(upperHeadRing, crownRing);
    builder.capRing(crownRing, 0, h, 0, crownColor, false);

    const addArmRing = (x: number, y: number, ry: number, rz: number, color: THREE.Color, z = 0, isLeft = true): number[] => {
        const ring: number[] = [];
        const angles = isLeft ? [60, 120, 180, 240, 300, 0] : [300, 240, 180, 120, 60, 0];
        for (const deg of angles) {
            const rad = (deg * Math.PI) / 180;
            ring.push(builder.vertex(x, y + Math.cos(rad) * ry, z + Math.sin(rad) * rz, color));
        }
        return ring;
    };

    for (const isLeft of [true, false]) {
        const sign = isLeft ? 1 : -1;
        const shoulderSocket = isLeft
            ? [clavChest[1]!, underChest[1]!, underChest[2]!, underChest[3]!, clavChest[3]!, clavChest[2]!]
            : [clavChest[5]!, underChest[5]!, underChest[6]!, underChest[7]!, clavChest[7]!, clavChest[6]!];

        const shoulderX = sign * m.shoulderHalfWidth;
        const elbowX = shoulderX + sign * m.upperArmLen;
        const wristX = elbowX + sign * m.lowerArmLen;
        const handEndX = wristX + sign * m.handLen;

        const deltoid = addArmRing(shoulderX + sign * 0.018 * h, shoulderY, 0.044 * h * muscle, 0.042 * h * muscle, torsoColor, 0, isLeft);
        const midUpper = addArmRing(shoulderX + sign * m.upperArmLen * 0.48, shoulderY, 0.039 * h * muscle, 0.037 * h * muscle, torsoColor, 0, isLeft);
        const bicepSkin = addArmRing(shoulderX + sign * m.upperArmLen * 0.5, shoulderY, 0.036 * h * muscle, 0.035 * h * muscle, skin, 0, isLeft);
        const elbow = addArmRing(elbowX, shoulderY, 0.032 * h * muscle, 0.031 * h * muscle, skin, 0, isLeft);
        const forearm = addArmRing((elbowX + wristX) * 0.5, shoulderY, 0.029 * h * muscle, 0.028 * h * muscle, skin, 0, isLeft);
        const wrist = addArmRing(wristX, shoulderY, 0.023 * h, 0.022 * h, skin, 0, isLeft);

        builder.bridgeClosedRings(shoulderSocket, deltoid);
        builder.bridgeClosedRings(deltoid, midUpper);
        builder.bridgeClosedRings(midUpper, bicepSkin);
        builder.bridgeClosedRings(bicepSkin, elbow);
        builder.bridgeClosedRings(elbow, forearm);
        builder.bridgeClosedRings(forearm, wrist);

        const palmBase = addArmRing(wristX + sign * m.handLen * 0.14, shoulderY, 0.017 * h, 0.028 * h, skin, 0.002 * h, isLeft);
        const palmMid = addArmRing(wristX + sign * m.handLen * 0.48, shoulderY, 0.015 * h, 0.03 * h, skin, 0.003 * h, isLeft);
        const knuckles = addArmRing(wristX + sign * m.handLen * 0.74, shoulderY - 0.002 * h, 0.013 * h, 0.028 * h, skin, 0.002 * h, isLeft);
        const mittenTip = addArmRing(handEndX, shoulderY - 0.005 * h, 0.009 * h, 0.021 * h, skin, 0, isLeft);

        builder.bridgeClosedRings(wrist, palmBase);

        const thumbLoop = isLeft
            ? [palmMid[5]!, palmBase[5]!, palmBase[0]!, palmBase[1]!, palmMid[1]!, palmMid[0]!]
            : [palmMid[3]!, palmBase[3]!, palmBase[4]!, palmBase[5]!, palmMid[5]!, palmMid[4]!];
        const skipEdges = isLeft ? new Set([5, 0]) : new Set([3, 4]);
        for (let i = 0; i < 6; i++) {
            if (skipEdges.has(i)) continue;
            const next = (i + 1) % 6;
            builder.addQuad(palmBase[i]!, palmBase[next]!, palmMid[next]!, palmMid[i]!);
        }

        const thumbX0 = wristX + sign * m.handLen * 0.36;
        const thumbX1 = wristX + sign * m.handLen * 0.62;
        const thumbBaseZ = 0.036 * h;
        const thumbTipZ = 0.048 * h;
        const thumbY0 = shoulderY - 0.006 * h;
        const thumbY1 = shoulderY - 0.014 * h;

        const thumbMidRing = [
            builder.vertex(thumbX0 + sign * 0.008 * h, thumbY0 + 0.01 * h, thumbBaseZ, skin),
            builder.vertex(thumbX0 - sign * 0.004 * h, thumbY0 + 0.008 * h, thumbBaseZ, skin),
            builder.vertex(thumbX0 - sign * 0.004 * h, thumbY0 - 0.004 * h, thumbBaseZ + 0.004 * h, skin),
            builder.vertex(thumbX0 + sign * 0.002 * h, thumbY0 - 0.01 * h, thumbBaseZ, skin),
            builder.vertex(thumbX0 + sign * 0.012 * h, thumbY0 - 0.004 * h, thumbBaseZ - 0.004 * h, skin),
            builder.vertex(thumbX0 + sign * 0.012 * h, thumbY0 + 0.006 * h, thumbBaseZ - 0.002 * h, skin),
        ];
        const thumbTipRing = [
            builder.vertex(thumbX1 + sign * 0.004 * h, thumbY1 + 0.007 * h, thumbTipZ, skin),
            builder.vertex(thumbX1 - sign * 0.003 * h, thumbY1 + 0.005 * h, thumbTipZ, skin),
            builder.vertex(thumbX1 - sign * 0.003 * h, thumbY1 - 0.003 * h, thumbTipZ + 0.002 * h, skin),
            builder.vertex(thumbX1 + sign * 0.001 * h, thumbY1 - 0.007 * h, thumbTipZ, skin),
            builder.vertex(thumbX1 + sign * 0.007 * h, thumbY1 - 0.003 * h, thumbTipZ - 0.002 * h, skin),
            builder.vertex(thumbX1 + sign * 0.007 * h, thumbY1 + 0.004 * h, thumbTipZ - 0.001 * h, skin),
        ];
        const orderedThumbMid = isLeft
            ? thumbMidRing
            : [thumbMidRing[2]!, thumbMidRing[1]!, thumbMidRing[0]!, thumbMidRing[5]!, thumbMidRing[4]!, thumbMidRing[3]!];
        const orderedThumbTip = isLeft
            ? thumbTipRing
            : [thumbTipRing[2]!, thumbTipRing[1]!, thumbTipRing[0]!, thumbTipRing[5]!, thumbTipRing[4]!, thumbTipRing[3]!];

        builder.bridgeClosedRings(thumbLoop, orderedThumbMid);
        builder.bridgeClosedRings(orderedThumbMid, orderedThumbTip);
        builder.capRing(orderedThumbTip, thumbX1 + sign * 0.004 * h, thumbY1, thumbTipZ + 0.003 * h, skin, false);

        builder.bridgeClosedRings(palmMid, knuckles);
        builder.bridgeClosedRings(knuckles, mittenTip);
        builder.capRing(mittenTip, handEndX, shoulderY - 0.005 * h, 0, skin, false);
    }

    const addLegRing = (cx: number, y: number, cz: number, rx: number, rz: number, color: THREE.Color, angles: readonly number[]): number[] => {
        const ring: number[] = [];
        for (const theta of angles) {
            ring.push(builder.vertex(cx + Math.sin(theta) * rx, y, cz + Math.cos(theta) * rz, color));
        }
        return ring;
    };

    const thighColor = options?.pantsColor ? baseUnder : skin;
    for (const isLeft of [true, false]) {
        const sign = isLeft ? 1 : -1;
        const hipX = sign * m.hipHalfWidth;
        const kneeY = m.pelvisY - m.thighLen;
        const angles = isLeft ? LEFT_LEG_ANGLES : RIGHT_LEG_ANGLES;
        const hipSocketLoop = isLeft
            ? [groinRing[0]!, groinRing[1]!, groinRing[2]!, groinRing[3]!, groinRing[4]!, groinMid]
            : [groinRing[0]!, groinMid, groinRing[4]!, groinRing[5]!, groinRing[6]!, groinRing[7]!];

        const upperThigh = addLegRing(hipX, m.pelvisY - m.thighLen * 0.25, 0, 0.06 * h * muscle, 0.058 * h * muscle, thighColor, angles);
        const midThigh = addLegRing(hipX, m.pelvisY - m.thighLen * 0.56, 0, 0.054 * h * muscle, 0.052 * h * muscle, thighColor, angles);
        const kneeUpper = addLegRing(hipX, kneeY + 0.005 * h, 0.003 * h, 0.044 * h * muscle, 0.043 * h * muscle, thighColor, angles);
        const kneeSkin = addLegRing(hipX, kneeY, 0.003 * h, 0.041 * h * muscle, 0.04 * h * muscle, skin, angles);
        const calfMid = addLegRing(hipX, (kneeY + m.footHeight) * 0.5, -0.003 * h, 0.038 * h * muscle, 0.037 * h * muscle, skin, angles);
        const ankle = addLegRing(hipX, m.footHeight * 1.15, 0, 0.029 * h, 0.03 * h, skin, angles);
        const shoeCollar = addLegRing(hipX, m.footHeight * 1.05, 0.004 * h, 0.034 * h, 0.036 * h, shoes, angles);
        const instep = addLegRing(hipX, m.footHeight * 0.48, m.footLen * 0.26, 0.042 * h, m.footLen * 0.46, shoes, angles);
        const sole = addLegRing(hipX, 0, m.footLen * 0.3, 0.044 * h, m.footLen * 0.5, shoes, angles);

        builder.bridgeClosedRings(upperThigh, hipSocketLoop);
        builder.bridgeClosedRings(midThigh, upperThigh);
        builder.bridgeClosedRings(kneeUpper, midThigh);
        builder.bridgeClosedRings(kneeSkin, kneeUpper);
        builder.bridgeClosedRings(calfMid, kneeSkin);
        builder.bridgeClosedRings(ankle, calfMid);
        builder.bridgeClosedRings(shoeCollar, ankle);
        builder.bridgeClosedRings(instep, shoeCollar);
        builder.bridgeClosedRings(sole, instep);
        builder.capRing(sole, hipX, 0, m.footLen * 0.3, shoes, true);
    }

    if (stylized) {
        for (const sign of [-1, 1]) {
            const eyeX = sign * 0.025 * h;
            builder.addBeveledRelief(eyeX, 0.916 * h, 0.07 * h, 0.019 * h, 0.014 * h, 0.008 * h, eyeWhite, 8);
            builder.addBeveledRelief(eyeX, 0.916 * h, 0.0745 * h, 0.009 * h, 0.01 * h, 0.0045 * h, eyes, 8);
            builder.addBeveledRelief(eyeX, 0.934 * h, 0.0695 * h, 0.02 * h, 0.004 * h, 0.0045 * h, hair, 6, -sign * 0.08);
        }
        const nose = nasalBridgeLayout(h);
        builder.addNasalBridge(nose.cx, nose.cy, nose.cz, nose.w, nose.h, nose.d, skin);
        builder.addBeveledRelief(0, 0.876 * h, 0.0625 * h, 0.025 * h, 0.005 * h, 0.006 * h, mouth, 6);
    }

    const geometry = builder.geometry();
    if (stylized) {
        geometry.userData.features = {
            chinY: m.neckY,
            neckY: m.neckY,
            crownRadiusM,
            eyes: 2,
            nose: true,
            mouth: true,
        };
    }
    return geometry;
}

interface BoneSegment {
    readonly index: number;
    readonly side: -1 | 0 | 1;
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
 * Generates a rigged, faceted (`flatShading: true, vertexColors: true`) `[1, 1, 1]` SI humanoid root,
 * `SkinnedMesh`, 55-bone `Skeleton`, and canonical sockets in `< 2 ms` with zero external network fetches.
 */
export function generateRiggedScaffoldPerson(input?: Partial<PersonRecipe>): {
    readonly root: THREE.Group;
    readonly mesh: THREE.SkinnedMesh;
    readonly builtSkeleton: BuiltHumanoidSkeleton;
    readonly recipe: PersonRecipe;
    readonly metrics: PersonAnthropometrics;
} {
    const recipe = resolvePersonRecipe(input);
    const metrics = computePersonAnthropometrics(recipe);
    const geometry = buildAnatomicalBodyGeometry(recipe, metrics);

    const root = new THREE.Group();
    root.name = "KolmogorovPerson";
    root.scale.set(1, 1, 1);

    const builtSkeleton = buildCanonicalSiHumanoidSkeleton(root, metrics, 1, 0);
    const { bones, boneIndexMap, skeleton } = builtSkeleton;

    const segments: BoneSegment[] = [];
    const addSeg = (from: string, to: string | undefined, side: -1 | 0 | 1, end?: THREE.Vector3): void => {
        const fb = bones[from];
        const tb = to ? bones[to] : undefined;
        if (!fb || (!tb && !end)) return;
        segments.push({
            index: boneIndexMap.get(fb)!,
            side,
            a: fb.getWorldPosition(new THREE.Vector3()),
            b: tb ? tb.getWorldPosition(new THREE.Vector3()) : end!,
        });
    };

    addSeg("hips", "spine", 0);
    addSeg("spine", "chest", 0);
    addSeg("chest", "upperChest", 0);
    addSeg("upperChest", "neck", 0);
    addSeg("neck", "head", 0);
    addSeg("head", undefined, 0, new THREE.Vector3(0, metrics.heightM, 0));

    for (const side of ["left", "right"] as const) {
        const sign = side === "left" ? 1 : -1;
        addSeg(`${side}Shoulder`, `${side}UpperArm`, sign);
        addSeg(`${side}UpperArm`, `${side}LowerArm`, sign);
        addSeg(`${side}LowerArm`, `${side}ForearmRoll`, sign);
        addSeg(`${side}ForearmRoll`, `${side}Hand`, sign);
        const hand = bones[`${side}Hand`]!;
        addSeg(`${side}Hand`, undefined, sign, hand.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(sign * metrics.handLen * 0.42, 0, 0)));
        addSeg(`${side}ThumbMetacarpal`, `${side}ThumbProximal`, sign);
        addSeg(`${side}ThumbProximal`, `${side}ThumbDistal`, sign);
        for (const fName of ["Index", "Middle", "Ring", "Little"] as const) {
            addSeg(`${side}${fName}Proximal`, `${side}${fName}Intermediate`, sign);
            addSeg(`${side}${fName}Intermediate`, `${side}${fName}Distal`, sign);
            const dist = bones[`${side}${fName}Distal`];
            if (dist) {
                addSeg(`${side}${fName}Distal`, undefined, sign, dist.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(sign * 0.01 * metrics.heightM, 0, 0)));
            }
        }
        addSeg(`${side}UpperLeg`, `${side}LowerLeg`, sign);
        addSeg(`${side}LowerLeg`, `${side}Foot`, sign);
        addSeg(`${side}Foot`, `${side}Toes`, sign);
    }

    const pos = geometry.getAttribute("position");
    const skinIndices = new Uint16Array(pos.count * 4);
    const skinWeights = new Float32Array(pos.count * 4);
    const pt = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const diff = new THREE.Vector3();
    const sideGuard = metrics.heightM * 0.008;

    for (let v = 0; v < pos.count; v++) {
        pt.fromBufferAttribute(pos, v);
        let first = segments[0]!;
        let second = segments[0]!;
        let d1 = Infinity;
        let d2 = Infinity;
        for (const seg of segments) {
            if (seg.side === 1 && pt.x < -sideGuard) continue;
            if (seg.side === -1 && pt.x > sideGuard) continue;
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
        const w1 = 1 / (d1 + 1e-5);
        const w2 = second === first ? 0 : 1 / (d2 + 0.0015);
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
        roughness: 0.72,
        metalness: 0.02,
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
