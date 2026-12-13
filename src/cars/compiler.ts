import * as THREE from "three";
import { BODY_SI, bodyRestCenterY } from "@khr3/body";
import {
    assertSceneIdentityWorldScale,
    computeLumpedMassProps,
    computeShapeInertia,
    exportKhrGlb,
    loadKhrGlb,
    resolveBodyMassFromColliders,
    type EcctrlPropellerTag,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrCarConfig,
    type KhrColliderSpec,
    type KhrExportNodeSpec,
    type KhrFlightConfig,
    type KhrSocketPose,
} from "@khr3/core";
import { solveWheelLoads } from "@khr3/core/ecctrl";
import { computeBundleLowestTireY } from "../world.ts";
import {
    formatKolmogorovGene,
} from "./gene.ts";
import {
    bakeDriveCurveLuts,
    unpackKolmogorovDriveTune,
} from "./curves.ts";
import {
    CAR_RECIPE_PRESETS,
    GENE_WORD,
    applyCarRecipe,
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
import { rigToKhrBundle } from "./garage/rigBundle.ts";
import {
    DEFAULT_LOADOUT,
    type VehicleArchetypeId,
    type VehicleLoadout,
} from "./garage/vehicleSpecs.ts";

export {
    CAR_RECIPE_PRESETS,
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

const REAR_GATE_ALIASES = new Set(["tailgate", "trunk", "liftgate"]);

const _wpScratch = new THREE.Vector3();
const _wqScratch = new THREE.Quaternion();
const _comBodyScratch = new THREE.Vector3();
const _comWorldScratch = new THREE.Vector3();

function recomputeBundleMassAndCom(bundle: KhrAssetBundle): void {
    let totalDynamicMass = 0;
    _comWorldScratch.set(0, 0, 0);
    for (const b of bundle.bodies) {
        if (b.isKinematic) continue;
        totalDynamicMass += b.mass;
        _wpScratch.fromArray(b.localPosition);
        _wqScratch.fromArray(b.localQuaternion);
        _comBodyScratch.fromArray(b.centerOfMass).applyQuaternion(_wqScratch).add(_wpScratch);
        _comWorldScratch.addScaledVector(_comBodyScratch, b.mass);
    }
    if (totalDynamicMass > 0) {
        _comWorldScratch.divideScalar(totalDynamicMass);
    }
    bundle.totalDynamicMass = totalDynamicMass;
    bundle.centerOfMass = [_comWorldScratch.x, _comWorldScratch.y, _comWorldScratch.z];
}

function finalizeGarageCarBundle(
    bundle: KhrAssetBundle,
    loadout: VehicleLoadout,
    options: CompileKolmogorovCarOptions,
    defaultSceneName: string,
    geneHexTag: string,
    explicitTuneByte: number | undefined,
): KhrAssetBundle {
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

    // Optional mass override (updates chassis mass, CoM, and wheel suspension loads)
    let massChanged = false;
    if (options.massKgOverride && options.massKgOverride > 200) {
        const chassisBody = bundle.bodies.find((b) => b.joint === null);
        if (chassisBody) {
            let otherMass = 0;
            for (const b of bundle.bodies) {
                if (b !== chassisBody && !b.isKinematic) otherMass += b.mass;
            }
            const nextChassisMass = Math.max(250, options.massKgOverride - otherMass);
            chassisBody.mass = nextChassisMass;
            const solvedChassis = resolveBodyMassFromColliders(
                chassisBody.colliders,
                nextChassisMass,
                chassisBody.centerOfMass,
                null,
                chassisBody.nodeName,
            );
            chassisBody.centerOfMass = solvedChassis.centerOfMass;
            chassisBody.inertiaDiagonal = solvedChassis.inertiaDiagonal;
            chassisBody.inertiaOrientation = solvedChassis.inertiaOrientation;
            recomputeBundleMassAndCom(bundle);
            massChanged = true;
        }
    }

    if (massChanged && bundle.wheels.length > 0) {
        const solved = solveWheelLoads(bundle.wheels, bundle.totalDynamicMass, bundle.centerOfMass);
        const r2 = (n: number): number => Math.round(n * 100) / 100;
        bundle.wheels = solved.map(({ tag, cornerMassKg, springK, dampingC }) => ({
            ...tag,
            springK: r2(springK),
            dampingC: r2(dampingC),
            ...(tag.brake ? { maxBrakeTorque: r2(cornerMassKg * 9.81 * tag.radius) } : {}),
        }));
    }

    // Apply 1-byte CurveLUT drive tuning & horsepower/RPM overrides
    if (explicitTuneByte !== undefined) {
        const tuneByte = explicitTuneByte & 0xff;
        const tune = unpackKolmogorovDriveTune(tuneByte);
        const luts = bakeDriveCurveLuts(tuneByte);
        const frontWeight =
            loadout.drivetrain === "fwd" ? 1.0 : loadout.drivetrain === "rwd" ? 0.0 : tune.splitIdx === 2 ? 0.4 : 0.5;
        const rearWeight =
            loadout.drivetrain === "rwd" ? 1.0 : loadout.drivetrain === "fwd" ? 0.0 : tune.splitIdx === 2 ? 0.6 : 0.5;
        const meanZ =
            bundle.wheels.length > 0
                ? bundle.wheels.reduce((acc, w) => acc + w.position[2], 0) / bundle.wheels.length
                : 0;

        for (const w of bundle.wheels) {
            const isFront = w.steer || w.position[2] >= meanZ;
            const driveWeight = isFront ? frontWeight : rearWeight;
            w.drive = driveWeight > 0;
            w.driveTorqueWeight = driveWeight > 0 ? driveWeight : 0;
            w.tireGripFactor = luts.gripFactor;
            w.lngSlipRatioCurveData = luts.lngSlipData;
            w.latSlipRatioCurveData = luts.latSlipData;
        }

        const hpPerTon = [195, 175, 225, 240][tune.torqueIdx] ?? 195;
        const engineHorsepower =
            options.engineHpOverride && options.engineHpOverride > 60
                ? Math.round(options.engineHpOverride)
                : Math.round((bundle.totalDynamicMass / 1000) * hpPerTon);

        bundle.tune = {
            ...bundle.tune,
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
    } else if (options.engineHpOverride || options.maxRpmOverride) {
        bundle.tune = {
            ...bundle.tune,
            ...(options.engineHpOverride && options.engineHpOverride > 60
                ? { engineHorsepower: Math.round(options.engineHpOverride) }
                : {}),
            ...(options.maxRpmOverride ? { engineMaxRPM: options.maxRpmOverride } : {}),
        };
    }

    // Ensure bit-31 / thruster vehicles carry 6DOF flightTune and CoM-aligned propeller Y
    if (bundle.propellers.length > 0) {
        const comY = bundle.centerOfMass[1];
        for (const prop of bundle.propellers) {
            if (Math.abs(prop.position[1] - comY) >= 0.05) {
                const dy = comY - prop.position[1];
                prop.position[1] = comY;
                prop.object.position.y += dy;
            }
            if (massChanged) {
                prop.maxThrust = Math.round(bundle.totalDynamicMass * 6.2);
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
            seatPos[2],
        ];
    }

    const hlLeftPos: [number, number, number] | undefined =
        bundle.sockets.Socket_Headlight_L ?? bundle.sockets.Headlight_FL;
    const hlRightPos: [number, number, number] | undefined =
        bundle.sockets.Socket_Headlight_R ?? bundle.sockets.Headlight_FR;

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
    ensureSocket("driverExit", exitPos);
    ensureSocket("Socket_DriverExit", exitPos);
    if (hlLeftPos) ensureSocket("Socket_Headlight_L", hlLeftPos);
    if (hlRightPos) ensureSocket("Socket_Headlight_R", hlRightPos);

    bundle.scene.userData = {
        ...bundle.scene.userData,
        kolmogorovGene: geneHexTag,
        kolmogorovArchetype: loadout.archetype,
        ...(explicitTuneByte !== undefined ? { kolmogorovTuneByte: explicitTuneByte & 0xff } : {}),
    };
    bundle.scene.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(bundle.scene);

    return bundle;
}

/**
 * Compiles any Kolmogorov Car Gene (`0x00000000..0xFFFFFFFF` or 5-byte `GENE_WORD` multi-archetype gene)
 * synchronously into a lofted sheet-metal CAD `@khr3/core` `KhrAssetBundle` with:
 * - `Y = 0` tire-crown `ShapeCastWheel` corners (`position[1] = -radius`, `travel = radius + sag`)
 * - Articulated `KHR_physics_rigid_bodies` breakaway panels including all 6 `DERBY_PANEL_ROLES`
 *   (`door_fl`, `door_fr`, `hood`, `rear_gate`, `bumper_front`, `bumper_rear`) plus fenders, mirrors, glass, engine, radiator
 * - Footprint-scaled composite mass/inertia, balanced wheel loads, and 1-byte `CurveLUT` torque/steer/slip curves
 * - Optional twin rear `6DOF` rocket boosters (`bit 31`)
 */
export function compileKolmogorovCarBundle(
    gene: number,
    options: CompileKolmogorovCarOptions = {},
): KhrAssetBundle {
    const loadout = unpackGarageGene(gene);
    const derivedTuneByte = ((gene >>> 3) ^ (gene >>> 11) ^ (gene >>> 21)) & 0xff;
    const tuneByte = (options.tuneByte ?? derivedTuneByte) & 0xff;
    const rig = buildVehicle(loadout.archetype, loadout);
    const bundle = rigToKhrBundle(rig, true);
    const geneTag = gene >= GENE_WORD ? formatGarageGene(gene) : formatKolmogorovGene(gene >>> 0);
    return finalizeGarageCarBundle(
        bundle,
        loadout,
        options,
        `KolmoCar_${geneTag}`,
        geneTag,
        tuneByte,
    );
}

/**
 * Compiles a named `CAR_RECIPE_PRESETS` slug (e.g. `"drift-coupe"`, `"group-b-rally"`, `"baja-trophy"`, `"sand-hypercar"`)
 * or declarative `CarRecipe` object synchronously into a lofted sheet-metal CAD `KhrAssetBundle`.
 */
export function compileKolmogorovRecipeBundle(
    recipe: CarRecipe | string,
    options: CompileKolmogorovCarOptions = {},
): KhrAssetBundle {
    const loadout = applyCarRecipe(DEFAULT_LOADOUT, recipe);
    const rig = buildVehicle(loadout.archetype, loadout);
    const bundle = rigToKhrBundle(rig, true);
    const slugTag = typeof recipe === "string" ? recipe : formatGarageGene(packGarageGene(loadout));
    const explicitTune = options.tuneByte ?? loadout.tune?.tuneByte;
    return finalizeGarageCarBundle(
        bundle,
        loadout,
        options,
        `KolmoCar_${slugTag.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
        formatGarageGene(packGarageGene(loadout)),
        explicitTune,
    );
}

function stripTransientCadAttributesForExport(root: THREE.Object3D): void {
    root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
        const geo = obj.geometry;
        if (geo.getAttribute("_cadBary")) geo.deleteAttribute("_cadBary");
        if (geo.getAttribute("_cadEdge")) geo.deleteAttribute("_cadEdge");
        if (!geo.getAttribute("normal")) geo.computeVertexNormals();
    });
}

/**
 * Exports any Kolmogorov Car Gene to a spec-valid Khronos glTF 2.0 `.glb` binary
 * carrying `KHR_physics_rigid_bodies`, `KHR_implicit_shapes`, `OMI_vehicle_wheel`, and `OMI_vehicle_thruster`.
 */
export async function exportKolmogorovCarGlb(
    source: number | CarRecipe,
    options: CompileKolmogorovCarOptions = {},
): Promise<Uint8Array> {
    const bundle = typeof source === "number"
        ? compileKolmogorovCarBundle(source, options)
        : compileKolmogorovRecipeBundle(source, options);
    stripTransientCadAttributesForExport(bundle.scene);

    const usedNames = new Set<string>();
    bundle.scene.traverse((obj) => {
        if (obj.name) usedNames.add(obj.name);
    });
    const allocUniqueName = (base: string): string => {
        let candidate = base;
        let suffix = 1;
        while (usedNames.has(candidate)) {
            candidate = `${base}_${suffix++}`;
        }
        usedNames.add(candidate);
        return candidate;
    };

    const exportNodes: KhrExportNodeSpec[] = [];

    for (const b of bundle.bodies) {
        if (b.joint === null) {
            b.colliders.forEach((col, idx) => {
                if (col.shape.type === "convexHull") {
                    exportNodes.push({
                        nodeName: col.shape.meshNodeName,
                        collider: {
                            meshNodeName: col.shape.meshNodeName,
                            convexHull: true,
                            friction: col.friction,
                            restitution: col.restitution,
                        },
                    });
                    return;
                }
                const colName = allocUniqueName(`${b.nodeName}_Col_${idx}`);
                const colNode = new THREE.Object3D();
                colNode.name = colName;
                colNode.position.fromArray(col.localPosition);
                colNode.quaternion.fromArray(col.localQuaternion);
                b.object.add(colNode);
                if (col.shape.type === "box") {
                    exportNodes.push({
                        nodeName: colName,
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
                extras: { role: b.role ?? "chassis" },
            });
        } else {
            const firstCol = b.colliders[0];
            const hasColOffset =
                Boolean(firstCol) &&
                Math.hypot(firstCol!.localPosition[0], firstCol!.localPosition[1], firstCol!.localPosition[2]) > 1e-5;
            const hasColQuat =
                Boolean(firstCol) &&
                1 - Math.abs(firstCol!.localQuaternion[3]) > 1e-5;
            const useChildColNode = Boolean(firstCol && firstCol.shape.type === "box" && (hasColOffset || hasColQuat));

            if (useChildColNode && firstCol && firstCol.shape.type === "box") {
                const colNodeName = allocUniqueName(`${b.nodeName}_Col_0`);
                const colNode = new THREE.Object3D();
                colNode.name = colNodeName;
                colNode.position.fromArray(firstCol.localPosition);
                colNode.quaternion.fromArray(firstCol.localQuaternion);
                b.object.add(colNode);
                exportNodes.push({
                    nodeName: colNodeName,
                    collider: {
                        shape: firstCol.shape,
                        friction: firstCol.friction,
                        restitution: firstCol.restitution,
                    },
                });
            }

            const isFixed = b.joint.kind === "fixed";
            exportNodes.push({
                nodeName: b.nodeName,
                motion: {
                    isKinematic: false,
                    mass: b.mass,
                    centerOfMass: b.centerOfMass,
                    inertiaDiagonal: b.inertiaDiagonal,
                    inertiaOrientation: b.inertiaOrientation,
                },
                ...(firstCol && firstCol.shape.type === "box" && !useChildColNode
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
                    drive: isFixed ? null : b.joint.drive,
                },
                extras: {
                    role: b.role,
                    ...(b.breakaway ? { breakaway: b.breakaway } : {}),
                },
            });
            for (const collider of b.colliders) {
                if (collider.shape.type !== "convexHull") continue;
                exportNodes.push({
                    nodeName: collider.shape.meshNodeName,
                    collider: {
                        meshNodeName: collider.shape.meshNodeName,
                        convexHull: true,
                        friction: collider.friction,
                        restitution: collider.restitution,
                    },
                });
            }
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

    bundle.scene.updateMatrixWorld(true);

    const bytes = await exportKhrGlb(bundle.scene, exportNodes, {
        tune: bundle.tune,
        kolmogorovGene: bundle.scene.userData.kolmogorovGene,
        kolmogorovArchetype: bundle.scene.userData.kolmogorovArchetype,
        ikSockets: bundle.sockets,
        ...(bundle.scene.userData.kolmogorovTuneByte !== undefined
            ? { kolmogorovTuneByte: bundle.scene.userData.kolmogorovTuneByte }
            : {}),
        ...(bundle.droneTune ? { droneTune: bundle.droneTune } : {}),
        ...(bundle.flightTune ? { flightTune: bundle.flightTune } : {}),
    });
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function buildBoxColliderSpec(
    size: [number, number, number],
    localPosition: [number, number, number],
    friction = 0.55,
    restitution = 0.14,
): KhrColliderSpec {
    return {
        shape: { type: "box", size },
        localPosition,
        localQuaternion: [0, 0, 0, 1],
        friction,
        restitution,
    };
}

function makeBodySpecFromBoxes(
    nodeName: string,
    object: THREE.Object3D,
    localPosition: [number, number, number],
    boxes: ReadonlyArray<{ size: [number, number, number]; pos: [number, number, number]; massKg: number }>,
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
    const colliders = boxes.map((bx) => buildBoxColliderSpec(bx.size, bx.pos, 0.52, 0.15));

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
        joint: null,
        object,
        role,
    };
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

    const hullMat = new THREE.MeshStandardMaterial({ color: 0xdbe4ee, roughness: 0.3, metalness: 0.48, flatShading: true });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.44, metalness: 0.58, flatShading: true });
    const accentMat = new THREE.MeshStandardMaterial({
        color: accentHex,
        emissive: accentHex,
        emissiveIntensity: 0.35,
        roughness: 0.3,
        metalness: 0.48,
        flatShading: true,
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
