import { exportKhrBundleToGlb } from "../cad/vehicleExport.ts";
export { exportKhrBundleToGlb };
import * as THREE from "three";
import { BODY_SI, bodyRestCenterY } from "../people/bodySi.ts";
import { assertSceneIdentityWorldScale, type KolmoAssetBundle } from "../cad/bundle.ts";
import {
    GENE_WORD,
    applyCarRecipe,
    formatKolmogorovGene,
    formatKolmogorovGene as formatGarageGene,
    packKolmogorovGene as packGarageGene,
    parseKolmogorovGene as parseGarageGene,
    unpackKolmogorovGene as unpackGarageGene,
    type CarRecipe,
} from "./garage/vehicleBlueprint.ts";
import {
    buildProceduralVehicle,
    type BuiltVehicleRig,
} from "./garage/vehicleBuilder.ts";
import { disposeRigBundle, rigToKhrBundle } from "./garage/rigBundle.ts";
import {
    DEFAULT_LOADOUT,
    type VehicleArchetypeId,
    type VehicleLoadout,
} from "./garage/vehicleSpecs.ts";

export {
    GENE_WORD,
    applyCarRecipe,
    buildProceduralVehicle,
    formatGarageGene,
    packGarageGene,
    parseGarageGene,
    rigToKhrBundle,
    unpackGarageGene,
    type BuiltVehicleRig,
    type CarRecipe,
    type VehicleArchetypeId,
    type VehicleLoadout,
};

export function buildVehicle(
    archetypeOrLoadout: VehicleArchetypeId | VehicleLoadout,
    loadout?: VehicleLoadout,
): BuiltVehicleRig {
    const resolved: VehicleLoadout =
        typeof archetypeOrLoadout === "string"
            ? { ...DEFAULT_LOADOUT, ...loadout, archetype: archetypeOrLoadout }
            : archetypeOrLoadout;
    return buildProceduralVehicle(resolved);
}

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
    /** Multiplier on breakaway latch & sever impulse thresholds (`default: 1.0`; use `0.65` for extra-explosive derby). */
    readonly armorScale?: number;
    /** Optional horsepower override. */
    readonly engineHpOverride?: number;
    /** Optional max RPM override. */
    readonly maxRpmOverride?: number;
    /** Optional display name stamped onto scene. */
    readonly label?: string;
}

const REAR_GATE_ALIASES = new Set(["tailgate", "trunk", "liftgate"]);

function finalizeGarageCarBundle(
    bundle: KolmoAssetBundle,
    loadout: VehicleLoadout,
    options: CompileKolmogorovCarOptions,
    defaultSceneName: string,
    geneHexTag: string,
): KolmoAssetBundle {
    bundle.scene.name = options.label
        ? `KolmoCar_${options.label.replace(/[^a-zA-Z0-9_-]/g, "_")}`
        : defaultSceneName;

    // Normalize rear opening panel (`tailgate` / `trunk` / `liftgate`) -> `rear_gate` for DERBY_PANEL_ROLES
    let renamedFrom: string | null = null;
    for (const b of bundle.bodies) {
        if (REAR_GATE_ALIASES.has(b.nodeName)) {
            renamedFrom = b.nodeName;
            b.nodeName = "rear_gate";
            b.object.name = "rear_gate";
            b.role = "rear_gate";
            if (b.joint) {
                b.joint.nodeName = "rear_gate";
                b.joint.role = "rear_gate";
            }
            break;
        }
    }
    if (renamedFrom) {
        for (const b of bundle.bodies) {
            if (b.joint && b.joint.connectedNodeName === renamedFrom) {
                b.joint.connectedNodeName = "rear_gate";
            }
        }
    }

    // Scale breakaway impulse thresholds
    const armorScale = Math.max(0.2, options.armorScale ?? 1.0);
    if (armorScale !== 1.0) {
        for (const b of bundle.bodies) {
            if (!b.breakaway) continue;
            b.breakaway = {
                breakImpulseNs: Math.max(1, Math.round(b.breakaway.breakImpulseNs * armorScale)),
                ...(b.breakaway.latchImpulseNs !== undefined
                    ? { latchImpulseNs: Math.max(1, Math.round(b.breakaway.latchImpulseNs * armorScale)) }
                    : {}),
            };
        }
    }

    // Stock @pinkaphant/ecctrl drivetrain & carConfig presets (matching EcctrlWrapper.tsx)
    const frontWeight = loadout.drivetrain === "fwd" ? 1.0 : loadout.drivetrain === "rwd" ? 0.0 : 1.0;
    const rearWeight = loadout.drivetrain === "rwd" ? 1.0 : loadout.drivetrain === "fwd" ? 0.0 : 2.0;
    const meanZ =
        bundle.wheels.length > 0
            ? bundle.wheels.reduce((acc, w) => acc + w.position[2], 0) / bundle.wheels.length
            : 0;
    for (const w of bundle.wheels) {
        const isFront = w.steer || w.position[2] >= meanZ;
        const driveWeight = isFront ? frontWeight : rearWeight;
        w.drive = driveWeight > 0;
        w.driveTorqueWeight = driveWeight;
    }

    for (const [name, value] of [["horsepower", options.engineHpOverride], ["max RPM", options.maxRpmOverride]] as const)
        if (value !== undefined && !(Number.isFinite(value) && value > 0)) throw new RangeError(`Invalid ${name} override ${value}`);
    const engineMaxRPM = options.maxRpmOverride ?? bundle.tune?.engineMaxRPM;
    const engineHorsepower =
        options.engineHpOverride === undefined ? bundle.tune?.engineHorsepower : Math.round(options.engineHpOverride);
    if (engineMaxRPM === undefined || engineHorsepower === undefined) throw new Error("Vehicle rig has no engine tune");
    bundle.tune = {
        ...bundle.tune,
        engineHorsepower,
        engineMaxRPM,
        shiftUpRPM: Math.round(engineMaxRPM * (5200 / 6000)),
        shiftDownRPM: Math.round(engineMaxRPM * (2200 / 6000)),
        shiftCooldown: 0.35,
        gearRatios: bundle.tune?.gearRatios ?? [3.2, 2.1, 1.45, 1.0, 0.82],
        finalDriveRatio: bundle.tune?.finalDriveRatio ?? 3.4,
        transmissionMode: "auto",
        reverseTorqueScale: 1,
        reverseRPMScale: 0.5,
    };

    // Ensure bit-31 / thruster vehicles carry 6DOF flightTune and CoM-aligned propeller Y
    if (bundle.propellers.length > 0) {
        const comY = bundle.centerOfMass[1];
        for (const prop of bundle.propellers) {
            if (Math.abs(prop.position[1] - comY) >= 0.05) {
                const dy = comY - prop.position[1];
                prop.position[1] = comY;
                prop.object.position.y += dy;
            }
        }
        if (!bundle.flightTune) {
            bundle.flightTune = {
                controlMode: "6DOF",
                rateP: 0,
                baseControlTorque: 0,
                linearDamping6DOF: 0,
            };
        }
    }

    // Ensure canonical driverSeat / driverExit / headlight sockets & socketPoses
    bundle.scene.updateMatrixWorld(true);
    const chassisBody = bundle.bodies.find((b) => b.joint === null);
    const chassisName = chassisBody?.object?.name ?? "Chassis";
    const idQuat: [number, number, number, number] = [0, 0, 0, 1];

    const seatPos: [number, number, number] =
        bundle.sockets.Hips_Driver ??
        bundle.sockets.IK_Hips_Driver ??
        bundle.sockets.DriverSeat ??
        bundle.sockets.driverSeat ??
        [bundle.centerOfMass[0], bundle.centerOfMass[1], bundle.centerOfMass[2]];

    let exitPos: [number, number, number] | undefined =
        bundle.sockets.DriverExit ?? bundle.sockets.driverExit;
    if (!exitPos) {
        const hullBox = new THREE.Box3().setFromObject(bundle.scene);
        const side = seatPos[0] >= 0 ? 1 : -1;
        const hullEdgeX = hullBox.isEmpty() ? seatPos[0] : side > 0 ? hullBox.max.x : hullBox.min.x;
        const tireGroundY = computeBundleLowestTireY(bundle);
        exitPos = [
            hullEdgeX + side * (BODY_SI.capsuleRadius * 2),
            tireGroundY + bodyRestCenterY(BODY_SI),
            Math.min(seatPos[2], (bundle.sockets.IK_DoorHandle_FL?.[2] ?? -0.25) - 0.45),
        ];
    }

    const hlLeftPos: [number, number, number] | undefined =
        bundle.sockets.Socket_Headlight_L ??
        bundle.sockets.Socket_Headlight_FL ??
        bundle.sockets.Headlight_FL ??
        bundle.sockets.Headlight_L;
    const hlRightPos: [number, number, number] | undefined =
        bundle.sockets.Socket_Headlight_R ??
        bundle.sockets.Socket_Headlight_FR ??
        bundle.sockets.Headlight_FR ??
        bundle.sockets.Headlight_R;

    const ensureSocket = (name: string, pos: [number, number, number]): void => {
        bundle.sockets[name] = [pos[0], pos[1], pos[2]];
        if (!bundle.socketPoses[name]) {
            bundle.socketPoses[name] = {
                name,
                position: [pos[0], pos[1], pos[2]],
                quaternion: idQuat,
                parentPartName: chassisName,
            };
        }
    };

    for (const [k, pos] of Object.entries(bundle.sockets)) {
        if (!bundle.socketPoses[k]) {
            bundle.socketPoses[k] = {
                name: k,
                position: [pos[0], pos[1], pos[2]],
                quaternion: idQuat,
                parentPartName: chassisName,
            };
        }
    }

    ensureSocket("driverSeat", seatPos);
    ensureSocket("Socket_DriverSeat", seatPos);
    ensureSocket("Socket_Seat_Driver", seatPos);
    const handle = bundle.sockets.IK_DoorHandle_FL;
    if (handle) {
        ensureSocket("Socket_Handle_FL", handle);
        ensureSocket("Socket_Step_FL", [handle[0], seatPos[1], handle[2]]);
    }
    ensureSocket("driverExit", exitPos);
    ensureSocket("Socket_DriverExit", exitPos);
    if (hlLeftPos) ensureSocket("Socket_Headlight_L", hlLeftPos);
    if (hlRightPos) ensureSocket("Socket_Headlight_R", hlRightPos);

    bundle.scene.userData = {
        ...bundle.scene.userData,
        kolmogorovGene: geneHexTag,
        kolmogorovArchetype: loadout.archetype,
    };
    bundle.scene.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(bundle.scene);

    return bundle;
}

/**
 * Compiles any Kolmogorov Car Gene (`0x00000000..0xFFFFFFFF` or 5-byte `GENE_WORD` multi-archetype gene)
 * synchronously into a lofted sheet-metal CAD `@khr3/core` `KolmoAssetBundle` with:
 * - Jounce-mounted `ShapeCastWheel` corners (`mountPos = p_wheel + up * (travel - Δy_1g)` with real `suspensionTravelM`)
 * - Articulated `KHR_physics_rigid_bodies` breakaway panels including all 6 `DERBY_PANEL_ROLES`
 *   (`door_fl`, `door_fr`, `hood`, `rear_gate`, `bumper_front`, `bumper_rear`) plus fenders, mirrors, glass, engine, radiator
 * - Footprint-scaled composite mass/inertia, balanced wheel loads, and 1-byte `CurveLUT` torque/steer/slip curves
 * - Optional twin rear `6DOF` rocket boosters (`bit 31`)
 */
export function compileKolmogorovCarBundle(
    gene: number,
    options: CompileKolmogorovCarOptions = {},
): KolmoAssetBundle {
    const loadout = unpackGarageGene(gene);
    const rig = buildVehicle(loadout.archetype, loadout);
    const bundle = rigToKhrBundle(rig, true);
    const geneTag = gene >= GENE_WORD ? formatGarageGene(gene) : formatKolmogorovGene(gene >>> 0);
    return finalizeGarageCarBundle(
        bundle,
        loadout,
        options,
        `KolmoCar_${geneTag}`,
        geneTag,
    );
}

/**
 * Compiles a declarative `CarRecipe` (or a gene string) synchronously into a lofted sheet-metal CAD
 * `KolmoAssetBundle`. The engine holds no named vehicles; consuming applications supply their own recipes.
 */
export function compileKolmogorovRecipeBundle(
    recipe: CarRecipe | string,
    options: CompileKolmogorovCarOptions = {},
): KolmoAssetBundle & Pick<BuiltVehicleRig, "indexedHull"> {
    const loadout = applyCarRecipe(DEFAULT_LOADOUT, recipe);
    const rig = buildVehicle(loadout.archetype, loadout);
    const bundle = rigToKhrBundle(rig, true);
    const slugTag = typeof recipe === "string" ? recipe : formatGarageGene(packGarageGene(loadout));
    finalizeGarageCarBundle(
        bundle,
        loadout,
        options,
        `KolmoCar_${slugTag.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
        formatGarageGene(packGarageGene(loadout)),
    );
    return Object.assign(bundle, {indexedHull:rig.indexedHull});
}

/**
 * Exports any Kolmogorov Car Gene to a spec-valid Khronos glTF 2.0 `.glb` binary
 * carrying `KHR_physics_rigid_bodies`, `KHR_implicit_shapes`, wheel, and thruster metadata.
 */
export async function exportKolmogorovCarGlb(
    source: number | CarRecipe,
    options: CompileKolmogorovCarOptions = {},
): Promise<Uint8Array> {
    const bundle = typeof source === "number"
        ? compileKolmogorovCarBundle(source, options)
        : compileKolmogorovRecipeBundle(source, options);
    try {
        return await exportKhrBundleToGlb(bundle);
    } finally {
        disposeRigBundle(bundle);
    }
}

export function computeBundleLowestTireY(
    bundle: {
        readonly wheels: ReadonlyArray<{
            readonly position: readonly [number, number, number];
            readonly radius: number;
        }>;
    },
    fallbackY = -0.64,
): number {
    if (!bundle.wheels || bundle.wheels.length === 0) return fallbackY;
    let lowest = Infinity;
    for (let i = 0; i < bundle.wheels.length; i++) {
        const w = bundle.wheels[i]!;
        const bottom = w.position[1] - w.radius;
        if (Number.isFinite(bottom) && bottom < lowest) {
            lowest = bottom;
        }
    }
    return Number.isFinite(lowest) ? lowest : fallbackY;
}
export { loadKhrGlb } from "@khr3/core/bundle";
