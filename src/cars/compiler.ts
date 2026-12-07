import * as THREE from "three";
import {
    ATTACHED_PANEL_INTERACTION_GROUPS,
    assertSceneIdentityWorldScale,
    computeLumpedMassProps,
    computeShapeInertia,
    exportKhrGlb,
    loadKhrGlb,
    type EcctrlPropellerTag,
    type EcctrlWheelTag,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrCarConfig,
    type KhrColliderSpec,
    type KhrExportNodeSpec,
    type KhrFlightConfig,
    type KhrJointSpec,
    type KhrSocketPose,
} from "@khr3/core";
import { solveWheelLoads } from "@khr3/core/vehicle";
import {
    formatKolmogorovGene,
    unpackKolmogorovGene,
    type KolmogorovCarBlueprint,
} from "./gene.js";
import {
    bakeDriveCurveLuts,
    unpackKolmogorovDriveTune,
} from "./curves.js";

export const DERBY_PANEL_ROLES = [
    "door_fl",
    "door_fr",
    "hood",
    "rear_gate",
    "bumper_front",
    "bumper_rear",
] as const;

export type DerbyPanelRole = (typeof DERBY_PANEL_ROLES)[number];

export interface CompileKolmogorovCarOptions {
    /** Optional 1-byte CurveLUT torque/steer/split/traction tune override (`0..255`). */
    readonly tuneByte?: number;
    /** Multiplier on breakaway latch & sever impulse thresholds (`default: 1.0`; use `0.65` for extra-explosive derby). */
    readonly armorScale?: number;
    /** Optional mass override in kg (e.g., from one of the 86 tagged R2 cars). */
    readonly massKgOverride?: number;
    /** Optional horsepower override (e.g., from one of the 86 tagged R2 cars). */
    readonly engineHpOverride?: number;
    /** Optional max RPM override. */
    readonly maxRpmOverride?: number;
    /** Optional display name stamped onto scene. */
    readonly label?: string;
}

const HARLEQUIN_PANEL_COLORS: Record<DerbyPanelRole, number> = {
    door_fl: 0x16a34a,
    door_fr: 0x0284c7,
    hood: 0xdc2626,
    rear_gate: 0xca8a04,
    bumper_front: 0x52525b,
    bumper_rear: 0x52525b,
};

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r4 = (n: number): number => Math.round(n * 10000) / 10000;

function makePanelMaterial(bp: KolmogorovCarBlueprint, role?: DerbyPanelRole): THREE.MeshStandardMaterial {
    if (bp.finish === "cad-harlequin" && role) {
        return new THREE.MeshStandardMaterial({
            color: HARLEQUIN_PANEL_COLORS[role],
            roughness: 0.42,
            metalness: 0.18,
        });
    }
    const roughness = bp.finish === "matte-primer" ? 0.82 : bp.finish === "flat-matte" ? 0.64 : 0.28;
    const metalness = bp.finish === "factory-gloss" ? 0.32 : 0.12;
    return new THREE.MeshStandardMaterial({
        color: bp.bodyColorHex,
        roughness,
        metalness,
    });
}

function buildBoxColliderSpec(
    size: [number, number, number],
    localPosition: [number, number, number],
    friction = 0.55,
    restitution = 0.14,
    collisionGroups?: number,
): KhrColliderSpec {
    return {
        shape: { type: "box", size },
        localPosition,
        localQuaternion: [0, 0, 0, 1],
        friction,
        restitution,
        ...(collisionGroups !== undefined ? { collisionGroups } : {}),
    };
}

function makeBodySpecFromBoxes(
    nodeName: string,
    object: THREE.Object3D,
    localPosition: [number, number, number],
    boxes: ReadonlyArray<{ size: [number, number, number]; pos: [number, number, number]; massKg: number }>,
    joint: KhrJointSpec | null,
    breakaway?: { latchImpulseNs?: number; breakImpulseNs: number },
    role: string | null = null,
): KhrBodySpec {
    const subBodies: KhrBodySpec[] = boxes.map((bx, i) => {
        const inertia = computeShapeInertia({ type: "box", size: bx.size }, bx.massKg);
        return {
            nodeName: `${nodeName}_part_${i}`,
            isKinematic: false,
            mass: bx.massKg,
            centerOfMass: [0, 0, 0],
            inertiaDiagonal: inertia,
            inertiaOrientation: [0, 0, 0, 1],
            localPosition: bx.pos,
            localQuaternion: [0, 0, 0, 1],
            colliders: [],
            joint: null,
            object,
            role: null,
        };
    });
    const lumped = computeLumpedMassProps(subBodies) ?? {
        mass: 20,
        com: [0, 0, 0] as [number, number, number],
        inertia: [2, 2, 2] as [number, number, number],
        inertiaFrame: [0, 0, 0, 1] as [number, number, number, number],
    };
    const colGroup = joint ? ATTACHED_PANEL_INTERACTION_GROUPS : undefined;
    const colliders = boxes.map((bx) => buildBoxColliderSpec(bx.size, bx.pos, 0.52, 0.15, colGroup));

    return {
        nodeName,
        isKinematic: false,
        hasExplicitMotion: true,
        hasExplicitCom: true,
        hasExplicitInertia: true,
        hasExplicitInertiaOrientation: true,
        mass: lumped.mass,
        centerOfMass: lumped.com,
        inertiaDiagonal: lumped.inertia,
        inertiaOrientation: lumped.inertiaFrame,
        localPosition,
        localQuaternion: [0, 0, 0, 1],
        colliders,
        joint,
        ...(breakaway ? { breakaway } : {}),
        object,
        role,
    };
}

function buildWheelGroup(bp: KolmogorovCarBlueprint, nodeName: string, isLeft: boolean): THREE.Group {
    const grp = new THREE.Group();
    grp.name = nodeName;
    const r = bp.tireRadiusM;
    const w = bp.tireWidthM;
    const sides = bp.wheelPreset === "turbofan" ? 18 : bp.wheelPreset === "beadlock" ? 14 : 16;

    const tireGeo = new THREE.CylinderGeometry(r, r, w, sides, 1);
    tireGeo.rotateZ(Math.PI * 0.5);
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.88, metalness: 0.05 });
    const tireMesh = new THREE.Mesh(tireGeo, tireMat);
    tireMesh.castShadow = true;
    tireMesh.receiveShadow = true;
    grp.add(tireMesh);

    const rimRadius = r * (bp.wheelPreset === "steelie" ? 0.58 : bp.wheelPreset === "beadlock" ? 0.54 : 0.66);
    const rimColor =
        bp.wheelPreset === "turbofan"
            ? 0xe4e4e7
            : bp.wheelPreset === "beadlock"
              ? 0xd97706
              : bp.wheelPreset === "five-spoke"
                ? 0xd4d4d8
                : 0x52525b;
    const rimGeo = new THREE.CylinderGeometry(rimRadius, rimRadius, w * 1.03, Math.max(8, sides - 2), 1);
    rimGeo.rotateZ(Math.PI * 0.5);
    const rimMat = new THREE.MeshStandardMaterial({ color: rimColor, roughness: 0.35, metalness: 0.68 });
    grp.add(new THREE.Mesh(rimGeo, rimMat));

    const hubGeo = new THREE.BoxGeometry(0.04, rimRadius * 1.5, rimRadius * 0.28);
    hubGeo.translate((isLeft ? 1 : -1) * (w * 0.51), 0, 0);
    const hubMat = new THREE.MeshStandardMaterial({ color: 0x27272a, roughness: 0.45, metalness: 0.55 });
    grp.add(new THREE.Mesh(hubGeo, hubMat));

    const spokeCrossGeo = new THREE.BoxGeometry(0.04, rimRadius * 0.28, rimRadius * 1.5);
    spokeCrossGeo.translate((isLeft ? 1 : -1) * (w * 0.51), 0, 0);
    grp.add(new THREE.Mesh(spokeCrossGeo, hubMat));

    const rotorGeo = new THREE.CylinderGeometry(rimRadius * 0.72, rimRadius * 0.72, w * 0.16, 12, 1);
    rotorGeo.rotateZ(Math.PI * 0.5);
    rotorGeo.translate((isLeft ? -1 : 1) * (w * 0.16), 0, 0);
    const rotorMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.28, metalness: 0.82 });
    grp.add(new THREE.Mesh(rotorGeo, rotorMat));

    const caliperGeo = new THREE.BoxGeometry(w * 0.22, rimRadius * 0.42, rimRadius * 0.28);
    caliperGeo.translate((isLeft ? -1 : 1) * (w * 0.16), rimRadius * 0.42, -rimRadius * 0.34);
    const caliperMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.36, metalness: 0.45 });
    grp.add(new THREE.Mesh(caliperGeo, caliperMat));

    return grp;
}

/**
 * Compiles any 32-bit unsigned Kolmogorov Car Gene (`0x00000000..0xFFFFFFFF`) synchronously
 * into a ready-to-mount `@khr3/core` `KhrAssetBundle` with:
 * - `Y = 0` tire-crown `ShapeCastWheel` corners (`position[1] = -radius`, `travel = radius + sag`)
 * - 6 dynamic `KHR_physics_rigid_bodies` breakaway panels (`door_fl`, `door_fr`, `hood`, `rear_gate`, `bumper_front`, `bumper_rear`)
 * - Footprint-scaled chassis mass, balanced power-to-weight, and 1-byte `CurveLUT` torque/steer/slip curves
 * - Optional twin rear `6DOF` rocket boosters (`bit 31`)
 */
export function compileKolmogorovCarBundle(
    gene: number,
    options: CompileKolmogorovCarOptions = {},
): KhrAssetBundle {
    const bp = unpackKolmogorovGene(gene);
    const derivedTuneByte = ((gene >>> 3) ^ (gene >>> 11) ^ (gene >>> 21)) & 0xff;
    const tuneByte = (options.tuneByte ?? derivedTuneByte) & 0xff;
    const tune = unpackKolmogorovDriveTune(tuneByte);
    const luts = bakeDriveCurveLuts(tuneByte);
    const armorScale = Math.max(0.2, options.armorScale ?? 1.0);

    const scene = new THREE.Group();
    scene.name = options.label
        ? `KolmoCar_${options.label.replace(/[^a-zA-Z0-9_-]/g, "_")}`
        : `KolmoCar_${formatKolmogorovGene(bp.gene)}`;

    const chassisGroup = new THREE.Group();
    chassisGroup.name = "Chassis";
    scene.add(chassisGroup);

    const L = bp.lengthM;
    const W = bp.widthM;
    const flareOut = bp.fenderFlares ? 0.075 : 0;
    const effectiveW = W + flareOut * 2;
    const r = bp.tireRadiusM;
    const sag = Math.min(0.16, r2(0.08 + bp.rideHeightM * 0.24));

    const groundY = -(2 * r) + sag * 0.35;
    const yBase = groundY + bp.chassisBottomY + bp.rideHeightM;
    const sillH = Math.max(0.32, bp.beltlineY - bp.chassisBottomY);
    const yBelt = yBase + sillH;
    const cabH = Math.max(0.34, bp.roofY - bp.beltlineY);
    const yRoof = yBelt + cabH;

    const zFront = L * 0.5;
    const zRear = -L * 0.5;
    const zCowl = zFront - bp.hoodLenM;
    const zCabRear = zCowl - bp.cabLenM;

    const bodyMat = makePanelMaterial(bp);
    const darkTrimMat = new THREE.MeshStandardMaterial({ color: 0x1f2128, roughness: 0.78, metalness: 0.15 });
    const glassMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.14,
        metalness: 0.55,
        transparent: true,
        opacity: 0.72,
    });
    const headlampMat = new THREE.MeshStandardMaterial({
        color: 0xfef3c7,
        emissive: 0xfde68a,
        emissiveIntensity: 0.85,
        roughness: 0.2,
    });
    const taillampMat = new THREE.MeshStandardMaterial({
        color: 0xdc2626,
        emissive: 0xb91c1c,
        emissiveIntensity: 0.7,
        roughness: 0.25,
    });

    const footprintRatio = (L * effectiveW) / (4.6 * 1.85);
    const heightRatio = 0.85 + 0.15 * (bp.roofY / 1.55);
    const baseMassDefault = Math.round((bp.archetype === "pickup" ? 1180 : 1120) * footprintRatio * heightRatio);
    const chassisCoreMassKg =
        options.massKgOverride && options.massKgOverride > 200
            ? Math.max(250, Math.round(options.massKgOverride - 125))
            : baseMassDefault;

    const underbodyThick = sillH * 0.56;
    const underbodyY = yBase + underbodyThick * 0.5;
    const underbodyMesh = new THREE.Mesh(
        new THREE.BoxGeometry(effectiveW * 0.94, underbodyThick, L * 0.92),
        darkTrimMat,
    );
    underbodyMesh.position.set(0, underbodyY, 0);
    underbodyMesh.castShadow = true;
    underbodyMesh.receiveShadow = true;
    chassisGroup.add(underbodyMesh);

    const fenderH = sillH * 0.92;
    const fenderW = W * 0.18 + flareOut;
    for (const side of [-1, 1] as const) {
        const fender = new THREE.Mesh(
            new THREE.BoxGeometry(fenderW, fenderH, bp.hoodLenM * 0.96),
            bodyMat,
        );
        fender.position.set(side * (effectiveW * 0.5 - fenderW * 0.5), yBase + fenderH * 0.5, (zFront + zCowl) * 0.5);
        fender.castShadow = true;
        fender.receiveShadow = true;
        chassisGroup.add(fender);
    }

    const rearWallH = bp.archetype === "pickup" ? sillH * 0.96 : sillH * 0.92;
    for (const side of [-1, 1] as const) {
        const qtr = new THREE.Mesh(
            new THREE.BoxGeometry(fenderW, rearWallH, bp.rearLenM * 0.96),
            bodyMat,
        );
        qtr.position.set(side * (effectiveW * 0.5 - fenderW * 0.5), yBase + rearWallH * 0.5, (zCabRear + zRear) * 0.5);
        qtr.castShadow = true;
        qtr.receiveShadow = true;
        chassisGroup.add(qtr);
    }

    const rearBedFloor = new THREE.Mesh(
        new THREE.BoxGeometry(W * 0.72, sillH * 0.35, bp.rearLenM * 0.94),
        bp.archetype === "pickup" ? darkTrimMat : bodyMat,
    );
    rearBedFloor.position.set(0, yBase + sillH * 0.22, (zCabRear + zRear) * 0.5);
    chassisGroup.add(rearBedFloor);

    const backSlopeCot = 1 / Math.tan((Math.max(20, Math.min(89, bp.backlightDeg)) * Math.PI) / 180);
    const roofInsetRear = Math.min(bp.cabLenM * 0.42, cabH * backSlopeCot * 0.65);
    const roofInsetFront = Math.min(bp.cabLenM * 0.32, cabH * 0.52);
    const roofLen = Math.max(0.42, bp.cabLenM - roofInsetFront - roofInsetRear);
    const zRoofCenter = zCowl - roofInsetFront - roofLen * 0.5;
    const cabTopW = W * 0.84;

    const roofMesh = new THREE.Mesh(new THREE.BoxGeometry(cabTopW, 0.08, roofLen), bodyMat);
    roofMesh.position.set(0, yRoof - 0.04, zRoofCenter);
    roofMesh.castShadow = true;
    chassisGroup.add(roofMesh);

    const wsAngle = Math.atan2(roofInsetFront, cabH);
    const wsSlopeLen = Math.hypot(roofInsetFront, cabH);
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(cabTopW * 0.93, wsSlopeLen * 0.96, 0.04), glassMat);
    windshield.position.set(0, yBelt + cabH * 0.48, zCowl - roofInsetFront * 0.52);
    windshield.rotation.x = wsAngle;
    chassisGroup.add(windshield);

    const blAngle = -Math.atan2(roofInsetRear, cabH);
    const blSlopeLen = Math.hypot(roofInsetRear, cabH);
    const backlight = new THREE.Mesh(new THREE.BoxGeometry(cabTopW * 0.92, blSlopeLen * 0.95, 0.04), glassMat);
    backlight.position.set(0, yBelt + cabH * 0.48, zCabRear + roofInsetRear * 0.52);
    backlight.rotation.x = blAngle;
    chassisGroup.add(backlight);

    const sideGlassLen = Math.max(0.36, roofLen * 0.98);
    for (const side of [-1, 1] as const) {
        const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.03, cabH * 0.84, sideGlassLen), glassMat);
        sideGlass.position.set(side * (cabTopW * 0.475), yBelt + cabH * 0.46, zRoofCenter);
        chassisGroup.add(sideGlass);

        const aPillar = new THREE.Mesh(new THREE.BoxGeometry(0.065, wsSlopeLen * 1.02, 0.085), bodyMat);
        aPillar.position.set(side * (cabTopW * 0.47), yBelt + cabH * 0.5, zCowl - roofInsetFront * 0.5);
        aPillar.rotation.x = wsAngle;
        chassisGroup.add(aPillar);

        const bPillar = new THREE.Mesh(new THREE.BoxGeometry(0.055, cabH * 0.94, 0.08), darkTrimMat);
        bPillar.position.set(side * (cabTopW * 0.475), yBelt + cabH * 0.47, zRoofCenter);
        chassisGroup.add(bPillar);

        const cPillar = new THREE.Mesh(new THREE.BoxGeometry(0.08, blSlopeLen * 1.02, 0.11), bodyMat);
        cPillar.position.set(side * (cabTopW * 0.47), yBelt + cabH * 0.5, zCabRear + roofInsetRear * 0.5);
        cPillar.rotation.x = blAngle;
        chassisGroup.add(cPillar);
    }

    const grilleMesh = new THREE.Mesh(new THREE.BoxGeometry(W * 0.44, sillH * 0.34, 0.05), darkTrimMat);
    grilleMesh.position.set(0, yBelt - 0.16, zFront + 0.008);
    chassisGroup.add(grilleMesh);

    const splitterMesh = new THREE.Mesh(new THREE.BoxGeometry(effectiveW * 0.96, 0.045, 0.14), darkTrimMat);
    splitterMesh.position.set(0, yBase + 0.03, zFront + 0.06);
    chassisGroup.add(splitterMesh);

    for (const side of [-1, 1] as const) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(W * 0.18, 0.11, 0.05), headlampMat);
        hl.name = side > 0 ? "headlight_l" : "headlight_r";
        hl.position.set(side * (W * 0.34), yBelt - 0.14, zFront + 0.01);
        chassisGroup.add(hl);

        const tl = new THREE.Mesh(new THREE.BoxGeometry(W * 0.18, 0.11, 0.05), taillampMat);
        tl.position.set(side * (W * 0.34), yBelt - 0.16, zRear - 0.01);
        chassisGroup.add(tl);
    }

    if (bp.dualExhaust) {
        for (const side of [-1, 1] as const) {
            const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.28, 8), darkTrimMat);
            pipe.rotation.x = Math.PI * 0.5;
            pipe.position.set(side * (W * 0.28), yBase + 0.06, zRear - 0.08);
            chassisGroup.add(pipe);
        }
    }

    const chassisBodySpec = makeBodySpecFromBoxes(
        "Chassis",
        chassisGroup,
        [0, 0, 0],
        [
            {
                size: [effectiveW * 0.96, sillH * 0.88, L * 0.92],
                pos: [0, yBase + sillH * 0.46, 0],
                massKg: chassisCoreMassKg * 0.78,
            },
            {
                size: [cabTopW * 0.94, cabH * 0.92, bp.cabLenM * 0.88],
                pos: [0, yBelt + cabH * 0.46, (zCowl + zCabRear) * 0.5],
                massKg: chassisCoreMassKg * 0.22,
            },
        ],
        null,
    );

    const bodies: KhrBodySpec[] = [chassisBodySpec];
    let jointIndex = 0;

    const addBreakawayPanel = (
        nodeName: DerbyPanelRole,
        pivot: [number, number, number],
        boxSize: [number, number, number],
        boxOffset: [number, number, number],
        massKg: number,
        kind: "revolute" | "fixed",
        axis: [number, number, number],
        limits: [number, number] | null,
        latchNs: number,
        breakNs: number,
        useTrim = false,
    ): void => {
        const pGroup = new THREE.Group();
        pGroup.name = nodeName;
        pGroup.position.set(pivot[0], pivot[1], pivot[2]);
        chassisGroup.add(pGroup);

        const pMesh = new THREE.Mesh(
            new THREE.BoxGeometry(boxSize[0], boxSize[1], boxSize[2]),
            useTrim && bp.finish !== "cad-harlequin" ? darkTrimMat : makePanelMaterial(bp, nodeName),
        );
        pMesh.position.set(boxOffset[0], boxOffset[1], boxOffset[2]);
        pMesh.castShadow = true;
        pMesh.receiveShadow = true;
        pGroup.add(pMesh);

        if (nodeName === "door_fl" || nodeName === "door_fr") {
            const sideSign = nodeName === "door_fl" ? 1 : -1;
            const handleMesh = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.045, 0.16), darkTrimMat);
            handleMesh.position.set(sideSign * (boxSize[0] * 0.55), boxSize[1] * 0.28, boxOffset[2] - boxSize[2] * 0.26);
            pGroup.add(handleMesh);

            const mirrorMesh = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.11), darkTrimMat);
            mirrorMesh.position.set(sideSign * (boxSize[0] * 0.5 + 0.07), boxSize[1] * 0.46, boxOffset[2] + boxSize[2] * 0.34);
            pGroup.add(mirrorMesh);
        }

        const drive =
            kind === "revolute"
                ? {
                      type: "angular" as const,
                      mode: "force" as const,
                      positionTarget: 0,
                      stiffness: 380,
                      damping: 32,
                      maxForce: 450,
                  }
                : null;

        const jointSpec: KhrJointSpec = {
            index: jointIndex++,
            nodeName,
            connectedNodeName: "Chassis",
            kind,
            axis,
            limits,
            enableCollision: false,
            drive,
            drives: drive ? [drive] : [],
            anchor1: pivot,
            anchor2: [0, 0, 0],
            role: nodeName,
        };

        bodies.push(
            makeBodySpecFromBoxes(
                nodeName,
                pGroup,
                pivot,
                [{ size: boxSize, pos: boxOffset, massKg }],
                jointSpec,
                {
                    latchImpulseNs: Math.round(latchNs * armorScale),
                    breakImpulseNs: Math.round(breakNs * armorScale),
                },
                nodeName,
            ),
        );
    };

    const doorLen = bp.cabLenM * 0.86;
    const doorH = sillH * 0.86;
    const doorThick = 0.08;
    const doorMass = Math.round(22 * (doorLen / 1.4));
    addBreakawayPanel(
        "door_fl",
        [effectiveW * 0.49, yBase + doorH * 0.54, zCowl - 0.05],
        [doorThick, doorH, doorLen],
        [0, 0, -doorLen * 0.5],
        doorMass,
        "revolute",
        [0, 1, 0],
        [0, 1.18],
        240,
        920,
    );
    addBreakawayPanel(
        "door_fr",
        [-effectiveW * 0.49, yBase + doorH * 0.54, zCowl - 0.05],
        [doorThick, doorH, doorLen],
        [0, 0, -doorLen * 0.5],
        doorMass,
        "revolute",
        [0, 1, 0],
        [-1.18, 0],
        240,
        920,
    );

    const hoodW = W * 0.66;
    const hoodLen = bp.hoodLenM * 0.92;
    addBreakawayPanel(
        "hood",
        [0, yBelt - 0.02, zCowl + 0.04],
        [hoodW, 0.07, hoodLen],
        [0, 0, hoodLen * 0.5],
        Math.round(20 * (hoodLen * hoodW)),
        "revolute",
        [-1, 0, 0],
        [0, 1.08],
        280,
        1050,
    );

    if (bp.archetype === "pickup") {
        const tgH = sillH * 0.82;
        addBreakawayPanel(
            "rear_gate",
            [0, yBase + 0.12, zRear + 0.04],
            [W * 0.72, tgH, 0.07],
            [0, tgH * 0.5, 0],
            19,
            "revolute",
            [-1, 0, 0],
            [0, 1.52],
            220,
            880,
        );
    } else {
        const trunkLen = bp.rearLenM * 0.88;
        addBreakawayPanel(
            "rear_gate",
            [0, yBelt - 0.02, zCabRear - 0.04],
            [W * 0.68, 0.07, trunkLen],
            [0, 0, -trunkLen * 0.5],
            18,
            "revolute",
            [1, 0, 0],
            [0, 1.05],
            240,
            940,
        );
    }

    const bumperH = Math.max(0.18, sillH * 0.36);
    addBreakawayPanel(
        "bumper_front",
        [0, yBase + bumperH * 0.5, zFront + 0.08],
        [effectiveW * 0.98, bumperH, 0.16],
        [0, 0, 0],
        24,
        "fixed",
        [1, 0, 0],
        null,
        520,
        1450,
        true,
    );
    addBreakawayPanel(
        "bumper_rear",
        [0, yBase + bumperH * 0.5, zRear - 0.08],
        [effectiveW * 0.98, bumperH, 0.16],
        [0, 0, 0],
        22,
        "fixed",
        [1, 0, 0],
        null,
        500,
        1400,
        true,
    );

    const allDynamicLumped = computeLumpedMassProps(bodies)!;
    const totalDynamicMass = allDynamicLumped.mass;
    const centerOfMass = allDynamicLumped.com;

    const zWheelF = r4(zFront - Math.max(0.58, r * 1.42));
    const zWheelR = r4(zRear + Math.max(0.58, r * 1.42));
    const xTrack = r4(effectiveW * 0.5 - bp.tireWidthM * 0.36);
    const gripFactor = luts.gripFactor;

    const frontWeight =
        bp.drivetrain === "fwd" ? 1.0 : bp.drivetrain === "rwd" ? 0.0 : tune.splitIdx === 2 ? 0.4 : 0.5;
    const rearWeight =
        bp.drivetrain === "rwd" ? 1.0 : bp.drivetrain === "fwd" ? 0.0 : tune.splitIdx === 2 ? 0.6 : 0.5;

    const wheelSpecs: Array<{ name: string; x: number; z: number; front: boolean; left: boolean }> = [
        { name: "wheel_fl", x: xTrack, z: zWheelF, front: true, left: true },
        { name: "wheel_fr", x: -xTrack, z: zWheelF, front: true, left: false },
        { name: "wheel_rl", x: xTrack, z: zWheelR, front: false, left: true },
        { name: "wheel_rr", x: -xTrack, z: zWheelR, front: false, left: false },
    ];

    const rawWheels: EcctrlWheelTag[] = wheelSpecs.map((ws) => {
        const wObj = buildWheelGroup(bp, ws.name, ws.left);
        wObj.position.set(ws.x, -r, ws.z);
        scene.add(wObj);
        const driveWeight = ws.front ? frontWeight : rearWeight;
        return {
            nodeName: ws.name,
            object: wObj,
            position: [ws.x, -r, ws.z],
            radius: r,
            width: bp.tireWidthM,
            steer: ws.front,
            drive: driveWeight > 0,
            brake: true,
            travel: r4(r + sag),
            sag,
            driveTorqueWeight: driveWeight > 0 ? driveWeight : 0,
            tireGripFactor: gripFactor,
            maxBrakeTorque: Math.round(totalDynamicMass * 2.4),
            maxSteeringAngle: 0.62,
            lngSlipRatioCurveData: luts.lngSlipData,
            latSlipRatioCurveData: luts.latSlipData,
        };
    });

    const solved = solveWheelLoads(rawWheels, totalDynamicMass, centerOfMass);
    const wheels: EcctrlWheelTag[] = solved.map((sw) => ({
        ...sw.tag,
        springK: sw.springK,
        dampingC: sw.dampingC,
    }));

    const propellers: EcctrlPropellerTag[] = [];
    let flightTune: Partial<KhrFlightConfig> | undefined;
    if (bp.addThrusters) {
        const podMat = new THREE.MeshStandardMaterial({ color: 0x27272a, roughness: 0.38, metalness: 0.72 });
        const glowMat = new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            emissive: 0x0284c7,
            emissiveIntensity: 1.4,
            roughness: 0.2,
        });
        for (const [suffix, sx] of [["l", 1], ["r", -1]] as const) {
            const pName = `booster_${suffix}`;
            const pGrp = new THREE.Group();
            pGrp.name = pName;
            const px = sx * (W * 0.26);
            const py = r4(Math.max(yBase + 0.12, centerOfMass[1]));
            const pz = zRear - 0.06;
            pGrp.position.set(px, py, pz);
            pGrp.quaternion.set(Math.SQRT1_2, 0, 0, Math.SQRT1_2);

            const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.28, 10), podMat);
            pGrp.add(nozzle);
            const core = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.04, 10), glowMat);
            core.position.set(0, -0.14, 0);
            pGrp.add(core);
            chassisGroup.add(pGrp);

            propellers.push({
                nodeName: pName,
                object: pGrp,
                position: [px, py, pz],
                quaternion: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
                maxThrust: Math.round(totalDynamicMass * 6.2),
                torqueRatio: 0,
                spinVisual: false,
                boostMultiplier: 1.45,
            });
        }
        flightTune = {
            controlMode: "6DOF",
            rateP: 0,
            baseControlTorque: 0,
            linearDamping6DOF: 0,
        };
    }

    const hpPerTon = [195, 175, 225, 240][tune.torqueIdx] ?? 195;
    const engineHorsepower =
        options.engineHpOverride && options.engineHpOverride > 60
            ? Math.round(options.engineHpOverride)
            : Math.round((totalDynamicMass / 1000) * hpPerTon);
    const carTune: Partial<KhrCarConfig> = {
        engineHorsepower,
        engineMaxRPM: options.maxRpmOverride ?? (tune.torqueIdx === 1 ? 5200 : tune.torqueIdx === 3 ? 8200 : 6800),
        gearRatios: tune.torqueIdx === 1 ? [4.1, 2.55, 1.72, 1.24, 0.94] : [3.55, 2.26, 1.58, 1.18, 0.92],
        finalDriveRatio: 3.7,
        transmissionMode: "auto",
        maxSteerAngle: 0.62,
        steerRate: 6.5,
        engineTorqueCurveData: luts.torqueData,
        steerAngleCurveData: luts.steerData,
    };

    const sockets: Record<string, [number, number, number]> = {
        driverSeat: [W * 0.2, yBelt + 0.14, (zCowl + zCabRear) * 0.5 + 0.08],
        driverExit: [effectiveW * 0.5 + 0.95, Math.max(0.55, yBase + 0.45), (zCowl + zCabRear) * 0.5],
    };
    const chassisName = bodies[0]?.object?.name ?? null;
    const socketPoses: Record<string, KhrSocketPose> = {
        driverSeat: {
            name: "driverSeat",
            position: sockets.driverSeat!,
            quaternion: [0, 0, 0, 1],
            parentPartName: chassisName,
        },
        driverExit: {
            name: "driverExit",
            position: sockets.driverExit!,
            quaternion: [0, 0, 0, 1],
            parentPartName: chassisName,
        },
    };

    scene.userData = {
        ...scene.userData,
        kolmogorovGene: formatKolmogorovGene(bp.gene),
        kolmogorovTuneByte: tuneByte,
    };
    scene.updateMatrixWorld(true);

    return {
        scene,
        bodies,
        wheels,
        propellers,
        sockets,
        socketPoses,
        totalDynamicMass,
        centerOfMass,
        tune: carTune,
        ...(flightTune ? { flightTune } : {}),
    };
}

/**
 * Exports any 32-bit Kolmogorov Car Gene to a spec-valid Khronos glTF 2.0 `.glb` binary
 * carrying `KHR_physics_rigid_bodies`, `KHR_implicit_shapes`, `OMI_vehicle_wheel`, and `OMI_vehicle_thruster`.
 */
export async function exportKolmogorovCarGlb(
    gene: number,
    options: CompileKolmogorovCarOptions = {},
): Promise<Uint8Array> {
    const bundle = compileKolmogorovCarBundle(gene, options);
    const exportNodes: KhrExportNodeSpec[] = [];

    for (const b of bundle.bodies) {
        if (b.joint === null) {
            b.colliders.forEach((col, idx) => {
                const colNode = new THREE.Object3D();
                colNode.name = `Chassis_Col_${idx}`;
                colNode.position.fromArray(col.localPosition);
                colNode.quaternion.fromArray(col.localQuaternion);
                b.object.add(colNode);
                if (col.shape.type === "box") {
                    exportNodes.push({
                        nodeName: colNode.name,
                        collider: {
                            shape: col.shape,
                            friction: col.friction,
                            restitution: col.restitution,
                        },
                    });
                }
            });
            exportNodes.push({
                nodeName: b.nodeName,
                motion: {
                    isKinematic: false,
                    mass: b.mass,
                    centerOfMass: b.centerOfMass,
                    inertiaDiagonal: b.inertiaDiagonal,
                    inertiaOrientation: b.inertiaOrientation,
                },
            });
        } else {
            const firstCol = b.colliders[0];
            const hasColOffset =
                Boolean(firstCol) &&
                Math.hypot(firstCol!.localPosition[0], firstCol!.localPosition[1], firstCol!.localPosition[2]) > 1e-5;
            if (firstCol && firstCol.shape.type === "box" && hasColOffset) {
                const colNodeName = `${b.nodeName}_Col_0`;
                const existingColNode = b.object.getObjectByName(colNodeName);
                const colNode = existingColNode ?? new THREE.Object3D();
                colNode.name = colNodeName;
                colNode.position.fromArray(firstCol.localPosition);
                colNode.quaternion.fromArray(firstCol.localQuaternion);
                if (!existingColNode) b.object.add(colNode);
                exportNodes.push({
                    nodeName: colNodeName,
                    collider: {
                        shape: firstCol.shape,
                        friction: firstCol.friction,
                        restitution: firstCol.restitution,
                    },
                });
            }
            exportNodes.push({
                nodeName: b.nodeName,
                motion: {
                    isKinematic: false,
                    mass: b.mass,
                    centerOfMass: b.centerOfMass,
                    inertiaDiagonal: b.inertiaDiagonal,
                    inertiaOrientation: b.inertiaOrientation,
                },
                ...(firstCol && firstCol.shape.type === "box" && !hasColOffset
                    ? {
                          collider: {
                              shape: firstCol.shape,
                              friction: firstCol.friction,
                              restitution: firstCol.restitution,
                          },
                      }
                    : {}),
                joint: {
                    connectedNodeName: b.joint.connectedNodeName,
                    kind: b.joint.kind,
                    axis: b.joint.axis,
                    limits: b.joint.limits,
                    enableCollision: b.joint.enableCollision,
                    drive: b.joint.drive,
                },
                extras: {
                    role: b.role,
                    ...(b.breakaway ? { breakaway: b.breakaway } : {}),
                },
            });
        }
    }

    for (const w of bundle.wheels) {
        exportNodes.push({
            nodeName: w.nodeName,
            wheel: {
                radius: w.radius,
                width: w.width,
                steering: w.steer,
                propulsion: w.drive,
                maxSteeringAngle: w.maxSteeringAngle,
                suspensionStiffness: w.springK,
                suspensionDampingCompression: w.dampingC,
                suspensionDampingRebound: w.dampingC,
                suspensionTravel: w.travel,
            },
            extras: { ecctrlWheel: { ...w, object: undefined } },
        });
    }

    for (const p of bundle.propellers) {
        exportNodes.push({
            nodeName: p.nodeName,
            thruster: { maxForce: p.maxThrust },
            extras: { ecctrlPropeller: { ...p, object: undefined } },
        });
    }

    bundle.scene.userData = {
        ...bundle.scene.userData,
        kolmogorovGene: formatKolmogorovGene(gene),
    };
    bundle.scene.updateMatrixWorld(true);

    const bytes = await exportKhrGlb(bundle.scene, exportNodes, {
        tune: bundle.tune,
        ...(bundle.droneTune ? { droneTune: bundle.droneTune } : {}),
        ...(bundle.flightTune ? { flightTune: bundle.flightTune } : {}),
    });
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function buildAnalyticalSpacecraftFuselageGeometry(): THREE.BufferGeometry {
    const stations = 24;
    const radial = 20;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= stations; i++) {
        const t = i / stations; // 0 = aft (-1.85 m), 1 = nose (+1.85 m)
        const z = -1.85 + t * 3.7;
        const noseTaper = t > 0.55 ? Math.pow(Math.max(0, 1 - (t - 0.55) / 0.45), 0.62) : 1.0;
        const aftTaper = t < 0.18 ? 0.72 + (t / 0.18) * 0.28 : 1.0;
        const halfW = Math.max(0.03, 0.64 * noseTaper * aftTaper);
        const halfH = Math.max(0.025, 0.36 * noseTaper * (0.82 + 0.18 * Math.sin(t * Math.PI)));
        const camberY = 0.54 - 0.08 * Math.pow(Math.max(0, t - 0.5) * 2, 1.8);

        for (let j = 0; j <= radial; j++) {
            const u = j / radial;
            const theta = u * Math.PI * 2;
            const ct = Math.cos(theta);
            const st = Math.sin(theta);
            // Smooth chined aerospace cross-section (superellipse n = 1.65)
            const sx = Math.sign(ct) * Math.pow(Math.abs(ct), 0.78) * halfW;
            const sy = camberY + Math.sign(st) * Math.pow(Math.abs(st), 0.86) * halfH * (st > 0 ? 1.12 : 0.76);
            positions.push(sx, sy, z);
            uvs.push(u, t);
        }
    }

    const ringStride = radial + 1;
    for (let i = 0; i < stations; i++) {
        for (let j = 0; j < radial; j++) {
            const a = i * ringStride + j;
            const b = a + 1;
            const c = (i + 1) * ringStride + j;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

function buildSweptDeltaWingGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0.85);
    shape.lineTo(1.74, -0.78);
    shape.lineTo(1.62, -1.24);
    shape.lineTo(0.45, -0.96);
    shape.lineTo(-0.45, -0.96);
    shape.lineTo(-1.62, -1.24);
    shape.lineTo(-1.74, -0.78);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
        depth: 0.065,
        bevelEnabled: true,
        bevelSize: 0.045,
        bevelThickness: 0.024,
        bevelSegments: 3,
    });
    geo.rotateX(-Math.PI * 0.5);
    geo.translate(0, 0.44, -0.15);
    geo.computeVertexNormals();
    return geo;
}

/**
 * Compiles a zero-GLB `[1, 1, 1]` SI analytical station-rib lofted 6DOF spacecraft `KhrAssetBundle` ready for
 * `<Game skybox="space" gravity={[0, 0, 0]}><Vehicle defaultPiloted bundle={ship} /><Actor /></Game>`.
 */
export function compileKolmogorovSpacecraftBundle(seed = 0x59ace01): KhrAssetBundle {
    const s = seed >>> 0;
    const huePalette = [0x38bdf8, 0xf59e0b, 0x34d399, 0xf43f5e, 0xe2e8f0] as const;
    const accentHex = huePalette[s % huePalette.length]!;

    const scene = new THREE.Group();
    scene.name = `Kolmo_Spacecraft_${(s >>> 0).toString(16)}`;

    const chassisObj = new THREE.Group();
    chassisObj.name = "chassis";
    scene.add(chassisObj);

    const hullMat = new THREE.MeshStandardMaterial({ color: 0xdbe4ee, roughness: 0.3, metalness: 0.48 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.44, metalness: 0.58 });
    const accentMat = new THREE.MeshStandardMaterial({
        color: accentHex,
        emissive: accentHex,
        emissiveIntensity: 0.35,
        roughness: 0.3,
        metalness: 0.48,
    });
    const canopyMat = new THREE.MeshPhysicalMaterial({
        color: 0x0ea5e9,
        roughness: 0.08,
        metalness: 0.14,
        transparent: true,
        opacity: 0.7,
    });

    const core = new THREE.Mesh(buildAnalyticalSpacecraftFuselageGeometry(), hullMat);
    core.name = "FuselageLoft";
    core.castShadow = true;
    chassisObj.add(core);

    const wings = new THREE.Mesh(buildSweptDeltaWingGeometry(), trimMat);
    wings.name = "DeltaWing";
    wings.castShadow = true;
    chassisObj.add(wings);

    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0);
    finShape.lineTo(0.76, 0);
    finShape.lineTo(0.42, 0.56);
    finShape.lineTo(0.08, 0.52);
    finShape.closePath();
    const finGeo = new THREE.ExtrudeGeometry(finShape, {
        depth: 0.032,
        bevelEnabled: true,
        bevelSize: 0.012,
        bevelThickness: 0.012,
        bevelSegments: 2,
    });
    finGeo.rotateY(Math.PI * 0.5);

    for (const sx of [-1.64, 1.64]) {
        const fin = new THREE.Mesh(finGeo, accentMat);
        fin.position.set(sx, 0.46, -0.52);
        fin.rotation.z = sx > 0 ? -0.22 : 0.22;
        chassisObj.add(fin);
    }

    const canopyGeo = new THREE.SphereGeometry(0.42, 20, 14);
    canopyGeo.scale(0.86, 0.68, 1.65);
    const canopy = new THREE.Mesh(canopyGeo, canopyMat);
    canopy.name = "Canopy";
    canopy.position.set(0, 0.78, 0.36);
    chassisObj.add(canopy);

    // Lathe de Laval rocket nozzles (Ecctrl ThrustPropeller local +Y thrusts forward when rotated +90 deg X)
    const bellPts = [
        new THREE.Vector2(0.11, -0.18),
        new THREE.Vector2(0.085, -0.06),
        new THREE.Vector2(0.16, 0.06),
        new THREE.Vector2(0.24, 0.2),
    ];
    const bellLatheGeo = new THREE.LatheGeometry(bellPts, 20);

    const qForward = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI * 0.5, 0, 0));
    const propellers: EcctrlPropellerTag[] = [];
    for (const [idx, sx] of [
        [0, -0.34],
        [1, 0.34],
    ] as const) {
        const bellGroup = new THREE.Group();
        bellGroup.name = `thruster_${idx}`;
        bellGroup.position.set(sx, 0.52, -1.84);
        bellGroup.quaternion.copy(qForward);
        const bellMesh = new THREE.Mesh(bellLatheGeo, accentMat);
        bellGroup.add(bellMesh);
        chassisObj.add(bellGroup);

        propellers.push({
            nodeName: bellGroup.name,
            object: bellGroup,
            position: [sx, 0.52, -1.84],
            quaternion: [qForward.x, qForward.y, qForward.z, qForward.w],
            maxThrust: 4600,
            torqueRatio: 0,
            invertThrust: false,
            invertTorque: idx === 1,
            spinVisual: false,
            boostMultiplier: 2.0,
        });
    }

    const chassisBody = makeBodySpecFromBoxes(
        "chassis",
        chassisObj,
        [0, 0, 0],
        [
            { size: [1.26, 0.78, 3.6], pos: [0, 0.54, 0], massKg: 320 },
            { size: [3.4, 0.14, 1.48], pos: [0, 0.46, -0.38], massKg: 120 },
        ],
        null,
        undefined,
        "chassis",
    );

    const seatPos: [number, number, number] = [0, 0.72, 0.35];
    const exitPos: [number, number, number] = [-1.9, 0.55, 0.1];
    const idQuat: [number, number, number, number] = [0, 0, 0, 1];
    const socketPoses: Record<string, KhrSocketPose> = {
        driverSeat: { name: "driverSeat", position: seatPos, quaternion: idQuat, parentPartName: "chassis" },
        driverExit: { name: "driverExit", position: exitPos, quaternion: idQuat, parentPartName: "chassis" },
    };

    const flightTune: Partial<KhrFlightConfig> = {
        controlMode: "6DOF",
        airDensity: 0,
        wingArea: 0,
        maxPitchRate: 2.2,
        maxRollRate: 2.8,
        maxYawRate: 2.0,
        rateP: 8.5,
        baseControlTorque: 2800,
        controlAuthorityTorque: 1800,
        throttleRate: 3.2,
        autoThrottleDecay: true,
        linearDamping6DOF: 0.24,
    };

    scene.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(scene);

    return {
        scene,
        bodies: [chassisBody],
        wheels: [],
        propellers,
        sockets: {
            driverSeat: seatPos,
            driverExit: exitPos,
        },
        socketPoses,
        totalDynamicMass: chassisBody.mass,
        centerOfMass: chassisBody.centerOfMass,
        flightTune,
    };
}

export { loadKhrGlb };
