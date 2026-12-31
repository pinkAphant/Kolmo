import * as THREE from "three";
import { KhrValidationError, type QuatTuple, type Vec3Tuple } from "@khr3/core";
import {
    assertUnitScale,
    cloneKhrBundle,
    cloneScene,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrJointSpec,
} from "@khr3/core/bundle";

export { assertUnitScale };
import type {
    CarConfigType,
    DroneConfigType,
    FlightConfigType,
    HeliConfigType,
    ShapeCastWheelProps,
    ThrustPropellerProps,
} from "@pinkaphant/ecctrl/vehicle";

import type { KhrSocketPose as KolmoSocketPose } from "@khr3/core/bundle";
export type { KolmoSocketPose };

interface Rotor {
    nodeName: string;
    object: THREE.Object3D;
    position: Vec3Tuple;
    quaternion?: QuatTuple;
}

export interface EcctrlWheelTag extends Rotor, Pick<ShapeCastWheelProps,
    "groundDetection" | "springK" | "dampingC" | "maxBrakeTorque" | "steerInvert" | "driveInvert" | "driveTorqueWeight" |
    "rollingResistanceCoef" | "lowVelThreshold" | "tireGripFactor" | "lngFrictionEllipseScale" | "latFrictionEllipseScale" |
    "relaxLngRate" | "relaxLatRate" | "minLngRelaxCoeff" | "minLatRelaxCoeff" | "lngSlipRatioCurveData" | "latSlipRatioCurveData" |
    "followPlatform" | "massRatioFallOffCurveData" | "applyCounterMass" | "applyCounterFriction" |
    "wheelModelLerpPosRate" | "wheelModelReversRotation"> {
    radius: number;
    width: number;
    steer: boolean;
    drive: boolean;
    brake: boolean;
    travel: number;
    staticSag?: number;
    maxSteeringAngle?: number;
    wheelDensity?: number;
}

export interface EcctrlPropellerTag extends Rotor, Pick<ThrustPropellerProps,
    "torqueRatio" | "invertThrust" | "invertTorque" | "boostMultiplier"> {
    maxThrust: number;
    spinVisual?: boolean;
    idleSpin?: number;
    maxGimbalAngle?: number;
}

/** Authoring metadata for aircraft, separate from ecctrl's drone settings. */
export interface FlightConfig {
    controlMode?: "FLIGHT" | "6DOF" | "VELOCITY" | "POSITION";
    wingArea?: number;
    aspectRatio?: number;
    liftSlope?: number;
    zeroLiftDrag?: number;
    inducedDragFactor?: number;
    sideForceSlope?: number;
    stallAngle?: number;
    airDensity?: number;
    aeroCenterOffset?: Vec3Tuple;
    maxPitchRate?: number;
    maxRollRate?: number;
    maxYawRate?: number;
    rateP?: number;
    turnCoordGain?: number;
    controlAuthorityTorque?: number;
    baseControlTorque?: number;
    throttleRate?: number;
    autoThrottleDecay?: boolean;
    linearDamping6DOF?: number;
}

/** Translates Kolmo authoring `flightTune` fields into `@pinkaphant/ecctrl/vehicle` `FlightConfigType`. */
export function toEcctrlFlightConfig(raw?: Readonly<Record<string, unknown>> | null): Partial<FlightConfigType> | undefined {
    if (!raw) return undefined;
    const area = typeof raw.wingArea === "number" ? Math.max(0.01, raw.wingArea) : undefined;
    const aspect = typeof raw.aspectRatio === "number" && raw.aspectRatio > 0 ? raw.aspectRatio : undefined;
    const span = typeof raw.wingSpan === "number"
        ? raw.wingSpan
        : area !== undefined && aspect !== undefined
            ? Math.sqrt(area * aspect)
            : undefined;
    const chord = typeof raw.wingChord === "number"
        ? raw.wingChord
        : area !== undefined && span !== undefined && span > 0
            ? area / span
            : undefined;
    const hasZeroRates = raw.rateP === 0 && raw.baseControlTorque === 0;
    return {
        ...(typeof raw.airDensity === "number" ? { airDensity: raw.airDensity } : {}),
        ...(area !== undefined ? { wingArea: area } : {}),
        ...(span !== undefined ? { wingSpan: span } : {}),
        ...(chord !== undefined ? { wingChord: chord } : {}),
        ...(typeof raw.liftZeroAoA === "number" ? { liftZeroAoA: raw.liftZeroAoA } : {}),
        ...(typeof raw.liftSlope === "number" ? { liftSlope: raw.liftSlope } : {}),
        ...(typeof raw.stallAngle === "number" ? { stallAngle: raw.stallAngle } : {}),
        ...(typeof raw.parasiticDragCoef === "number"
            ? { parasiticDragCoef: raw.parasiticDragCoef }
            : typeof raw.zeroLiftDrag === "number"
                ? { parasiticDragCoef: raw.zeroLiftDrag }
                : {}),
        ...(typeof raw.sideForceSlope === "number" ? { sideForceSlope: raw.sideForceSlope } : {}),
        ...(Array.isArray(raw.aeroCenterOffset) && raw.aeroCenterOffset.length === 3
            ? { aeroCenterOffset: raw.aeroCenterOffset as [number, number, number] }
            : {}),
        ...(typeof raw.throttleSlewRate === "number"
            ? { throttleSlewRate: raw.throttleSlewRate }
            : typeof raw.throttleRate === "number"
                ? { throttleSlewRate: raw.throttleRate }
                : {}),
        ...(hasZeroRates
            ? { pitchAuthority: 0, rollAuthority: 0, yawAuthority: 0, angularDampingRates: [0, 0, 0] }
            : {}),
    };
}

export interface KolmoJointSpec extends KhrJointSpec {
    role?: string | null;
}

export interface KolmoBodySpec extends KhrBodySpec {
    role?: string | null;
    breakaway?: { breakImpulseNs: number; latchImpulseNs?: number };
    joint: KolmoJointSpec | null;
}

export type ConstructionPoints = Record<string, { position: Vec3Tuple; tangent: Vec3Tuple; stockLengthM?: number }>;

/** Core owns the scene, rigid bodies and triggers. Kolmo owns the asset metadata. */
export interface KolmoAssetBundle extends KhrAssetBundle {
    /** Construction landmarks in the asset frame. Never exported as scene nodes. */
    constructionPoints?: ConstructionPoints;
    bodies: KolmoBodySpec[];
    wheels: EcctrlWheelTag[];
    propellers: EcctrlPropellerTag[];
    sockets: Record<string, Vec3Tuple>;
    socketPoses: Record<string, KolmoSocketPose>;
    totalDynamicMass: number;
    centerOfMass: Vec3Tuple;
    tune?: CarConfigType;
    droneTune?: DroneConfigType;
    heliTune?: Partial<HeliConfigType>;
    flightTune?: FlightConfig;
}

export function assertSceneIdentityWorldScale(root: THREE.Object3D): void {
    root.updateWorldMatrix(true, true);
    const scale = new THREE.Vector3();
    root.traverse(node => {
        scale.setFromMatrixScale(node.matrixWorld);
        if (node.matrixWorld.determinant() < 0) scale.x *= -1;
        assertUnitScale(scale, node.name || node.uuid);
    });
}

export { computeAssemblyMassAndCom, STANDARD_GRAVITY, DEFAULT_SI_WHEEL_DENSITY, wheelMassKg, WHEEL_STATIC_SAG, wheelJounceLift, roadSuspension, solveWheelLoads } from "@khr3/cad/mechanics";

/** Core restores mounted subtrees while cloning. Rebind the asset tags to that new graph. */
export function cloneKolmoBundle(source: KolmoAssetBundle): KolmoAssetBundle {
    return rebindKolmoBundle(source, cloneKhrBundle(source));
}

/** Rendering can be abandoned. Register these GPU references only at commit. */
export function cloneKolmoScene(source: KolmoAssetBundle): KolmoAssetBundle {
    const clone = rebindKolmoBundle(source, cloneScene(source));
    // WebGLRenderer uploads geometry before checking material.visible. Keep the
    // KHR collision nodes exportable but out of all camera layers on play clones.
    clone.scene.traverse(node => {
        const data = node.userData;
        if (data.khrColliderOnly === true || data.kolmoColliderOnly === true || data.colliderOnly === true) {
            node.traverse(child => child.layers.disableAll());
        }
    });
    return clone;
}

function rebindKolmoBundle(source: KolmoAssetBundle, cloned: KhrAssetBundle): KolmoAssetBundle {
    const nodes = new Map<string, THREE.Object3D>();
    cloned.scene.traverse(node => nodes.set(node.name, node));
    function cloneRotor<T extends Rotor>({ object, ...data }: T) {
        const target = nodes.get(object.name);
        if (!target) throw new KhrValidationError(`Missing cloned rotor "${object.name}"`);
        return { ...structuredClone(data), object: target };
    }
    const { scene, bodies, triggers, wheels, propellers, ...metadata } = source;
    return {
        ...cloned,
        ...structuredClone(metadata),
        wheels: wheels.map(tag => cloneRotor(tag)),
        propellers: propellers.map(tag => cloneRotor(tag)),
    };
}
