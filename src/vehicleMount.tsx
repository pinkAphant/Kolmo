import { use, useCallback, useEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { useFrame, useLoader } from "@react-three/fiber";
import type { Entity } from "koota";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    KhrCollider,
    applyBodyMotion,
    readScene,
    type KhrParsedAsset,
    type KhrParsedBody,
} from "@khr3/r3f";
import {
    EcctrlVehicle,
    ShapeCastWheel,
    ThrustPropeller,
    type CarConfigType,
    type DroneConfigType,
    type EcctrlVehicleHandle,
    type EcctrlVehicleProps,
    type ShapeCastWheelProps,
    type ThrustPropellerProps,
    type WaterConfigType,
} from "@pinkaphant/ecctrl/vehicle";
import { exportKhrBundleToGlb } from "./cad/vehicleExport.ts";
import { wheelJounceLift, type KolmoAssetBundle } from "./cad/bundle.ts";
import { assignHandle } from "./playContext.ts";
import { hideColliderOnly } from "./cad/colliderOnly.ts";

const loader = new GLTFLoader();
const gltfCache = new WeakMap<object, Promise<GLTF>>();
const bytesCache = new Map<ArrayBuffer, Promise<GLTF>>();
const _qa = new THREE.Quaternion();
const _local = new THREE.Vector3();
const _worldQuat = new THREE.Quaternion();
const _chassisQuat = new THREE.Quaternion();

export interface VehicleSeat {
    readonly name: string;
    readonly position: readonly [number, number, number];
}

export interface KolmoVehicleHandle extends EcctrlVehicleHandle {
    asset: KhrParsedAsset;
    seats: readonly VehicleSeat[];
    /** SpotLights parented to the rendered chassis body; beams aim along chassis +Z. */
    headlights: readonly THREE.SpotLight[];
}

export interface VehicleMountProps extends Omit<EcctrlVehicleProps, "ref" | "position" | "rotation" | "quaternion" | "carConfig" | "droneConfig"> {
    readonly src?: string;
    readonly bytes?: ArrayBuffer | Uint8Array;
    readonly asset?: KhrParsedAsset;
    readonly bundle?: KolmoAssetBundle;
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly carConfig?: Partial<CarConfigType>;
    readonly droneConfig?: Partial<DroneConfigType>;
    readonly vehicleRef?: Ref<KolmoVehicleHandle | null>;
    readonly entityCell?: { current: Entity | null };
    readonly assetCell?: { current: KhrParsedAsset | null };
    readonly density?: number;
    readonly wheelConfig?: Pick<ShapeCastWheelProps, "debug" | "debuggerArrowScale" | "lngFrictionEllipseScale" | "latFrictionEllipseScale" | "groundDetection">;
    readonly propellerConfig?: Pick<ThrustPropellerProps, "debug">;
    readonly disabledPropeller?: string;
}

function parseGltf(bytes: ArrayBuffer, label: string): Promise<GLTF> {
    const cached = bytesCache.get(bytes);
    if (cached) return cached;
    const pending = new Promise<GLTF>((resolve, reject) => {
        loader.parse(bytes as ArrayBuffer, "", resolve, reject);
    });
    bytesCache.set(bytes, pending);
    void label;
    return pending;
}

function gltfForBundle(bundle: KolmoAssetBundle): Promise<GLTF> {
    const cached = gltfCache.get(bundle);
    if (cached) return cached;
    const pending = exportKhrBundleToGlb(bundle).then((bytes) => parseGltf(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        bundle.scene.name || "vehicle",
    ));
    gltfCache.set(bundle, pending);
    return pending;
}

/** Wheel shape-casts skip a body whose `userData.ecctrl.excludeVehicleRay` is set. Same check as `ShapeCastWheel`. */
function vehicleRayIgnored(userData: object): object {
    const record = userData as { ecctrl?: Record<string, unknown> };
    return { ...userData, ecctrl: { ...record.ecctrl, excludeVehicleRay: true, excludeCharacterRay: true } };
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function pickChassis(asset: KhrParsedAsset): KhrParsedBody {
    const named = asRecord(asset.scene.userData.ecctrl)?.chassisNode;
    if (typeof named === "string") {
        const match = asset.bodies.find((body) => body.object.name === named);
        if (match) return match;
    }
    return asset.bodies.find((body) => body.motion && body.motion.isKinematic !== true) ?? asset.bodies[0]!;
}

type WheelTuning = Partial<Pick<ShapeCastWheelProps, "driveTorqueWeight" | "maxBrakeTorque" | "tireGripFactor" | "rollingResistanceCoef"
    | "latFrictionEllipseScale" | "relaxLngRate" | "relaxLatRate" | "lngSlipRatioCurveData" | "latSlipRatioCurveData" | "rayShapeH" | "wheelModelDensity">>;
type PropellerTuning = Partial<Pick<ThrustPropellerProps, "torqueRatio" | "boostMultiplier" | "invertThrust" | "invertTorque" | "propellerModelUpdate">>;

interface Anchor {
    readonly name: string;
    readonly object: THREE.Object3D;
    readonly position: [number, number, number];
    readonly quaternion: [number, number, number, number];
    readonly radius: number;
    readonly travel: number;
    readonly steer: boolean;
    readonly drive: boolean;
    readonly brake: boolean;
    readonly springK?: number;
    readonly dampingC?: number;
    readonly steerInvert?: boolean;
    readonly driveInvert?: boolean;
    readonly maxThrust?: number;
    /** Authored tuning passed straight to the ecctrl component. Absent fields keep ecctrl's defaults. */
    readonly wheelTuning?: WheelTuning;
    readonly propellerTuning?: PropellerTuning;
    /** Copy of the authored tire at the origin, so the suspension node poses it once. */
    readonly visual?: THREE.Object3D;
}

const WHEEL_NUMBERS = ["driveTorqueWeight", "maxBrakeTorque", "tireGripFactor", "rollingResistanceCoef",
    "latFrictionEllipseScale", "relaxLngRate", "relaxLatRate"] as const;
const WHEEL_CURVES = ["lngSlipRatioCurveData", "latSlipRatioCurveData"] as const;

function wheelTuning(data: Record<string, unknown>): WheelTuning {
    const out: Record<string, unknown> = {};
    for (const key of WHEEL_NUMBERS) if (typeof data[key] === "number") out[key] = data[key];
    for (const key of WHEEL_CURVES) if (Array.isArray(asRecord(data[key])?.points)) out[key] = data[key];
    // ecctrl takes the half height of the wheel cylinder.
    if (typeof data.width === "number") out.rayShapeH = data.width / 2;
    if (typeof data.wheelDensity === "number") out.wheelModelDensity = data.wheelDensity;
    return out;
}

function propellerTuning(data: Record<string, unknown>): PropellerTuning {
    const out: Record<string, unknown> = {};
    for (const key of ["torqueRatio", "boostMultiplier"]) if (typeof data[key] === "number") out[key] = data[key];
    for (const key of ["invertThrust", "invertTorque"]) if (typeof data[key] === "boolean") out[key] = data[key];
    if (typeof data.spinVisual === "boolean") out.propellerModelUpdate = data.spinVisual;
    return out;
}

function readAnchors(asset: KhrParsedAsset, chassis: KhrParsedBody): { wheels: Anchor[]; propellers: Anchor[]; seats: VehicleSeat[] } {
    asset.scene.updateMatrixWorld(true);
    const wheels: Anchor[] = [];
    const propellers: Anchor[] = [];
    const seats: VehicleSeat[] = [];
    asset.scene.traverse((object) => {
        hideColliderOnly(object);
        const data = asRecord(object.userData.ecctrl);
        if (!data) return;
        chassis.object.worldToLocal(object.getWorldPosition(_local));
        _chassisQuat.copy(chassis.object.getWorldQuaternion(_chassisQuat)).invert();
        _worldQuat.copy(object.getWorldQuaternion(_worldQuat)).premultiply(_chassisQuat);
        const position: [number, number, number] = [_local.x, _local.y, _local.z];
        const quaternion: [number, number, number, number] = [_worldQuat.x, _worldQuat.y, _worldQuat.z, _worldQuat.w];
        if (typeof data.radius === "number") {
            const travel = typeof data.travel === "number" ? data.travel : 0.12;
            const lift = wheelJounceLift(travel);
            _local.set(0, lift, 0).applyQuaternion(_chassisQuat.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]));
            position[0] += _local.x;
            position[1] += _local.y;
            position[2] += _local.z;
            const visual = object.clone(true);
            visual.position.set(0, 0, 0);
            visual.quaternion.identity();
            visual.visible = true;
            visual.traverse((child) => {
                const mesh = child as THREE.Mesh;
                if (!mesh.isMesh) return;
                mesh.visible = true;
                mesh.frustumCulled = false;
            });
            // The authored node stays in the scene for names and anchors, but must not draw a second tire.
            object.visible = false;
            wheels.push({
                name: object.name || "wheel",
                object, position, quaternion, visual,
                wheelTuning: wheelTuning(data),
                radius: data.radius,
                travel,
                steer: data.steer === true,
                drive: data.drive !== false,
                brake: data.brake !== false,
                springK: typeof data.springK === "number" ? data.springK : undefined,
                dampingC: typeof data.dampingC === "number" ? data.dampingC : undefined,
                steerInvert: data.steerInvert === true,
                driveInvert: data.driveInvert === true,
            });
        } else if (typeof data.maxThrust === "number") {
            propellers.push({
                name: object.name || "propeller",
                object, position, quaternion,
                radius: 0, travel: 0, steer: false, drive: false, brake: false,
                maxThrust: data.maxThrust,
                propellerTuning: propellerTuning(data),
            });
        }
        if (data.seat === true || /seat|Socket_DriverSeat/i.test(object.name)) {
            seats.push({ name: object.name || "seat", position });
        }
    });
    return { wheels, propellers, seats };
}

function applyChassisMass(body: EcctrlVehicleHandle["body"] | null | undefined, chassis: KhrParsedBody, density: number | undefined): boolean {
    if (!body) return false;
    try {
        const count = body.numColliders();
        if (typeof density === "number") {
            for (let i = 0; i < count; i += 1) {
                const collider = body.collider(i);
                if (!collider.isSensor()) collider.setDensity(density);
            }
            body.recomputeMassPropertiesFromColliders();
            return true;
        }
        if (chassis.motion?.mass !== undefined) {
            applyBodyMotion(body, chassis.motion, chassis.scale);
            return true;
        }
        for (let i = 0; i < count; i += 1) {
            const collider = body.collider(i);
            if (!collider.isSensor()) collider.setDensity(1);
        }
        body.recomputeMassPropertiesFromColliders();
        return true;
    } catch {
        return false;
    }
}

function findNamed(asset: KhrParsedAsset, name: string | undefined): THREE.Object3D | null {
    if (!name) return null;
    const inScene = asset.scene.getObjectByName(name);
    if (inScene) return inScene;
    for (const body of asset.bodies) {
        if (body.object.name === name) return body.object;
        const nested = body.object.getObjectByName(name);
        if (nested) return nested;
    }
    return null;
}

function chassisLocalOffset(node: THREE.Object3D | null, chassis: KhrParsedBody, fallback: THREE.Vector3): THREE.Vector3 {
    if (!node) return fallback.clone();
    let under = false;
    for (let parent: THREE.Object3D | null = node; parent; parent = parent.parent) {
        if (parent === chassis.object) under = true;
    }
    const out = new THREE.Vector3();
    if (under) {
        chassis.object.updateWorldMatrix(true, true);
        node.getWorldPosition(out);
        chassis.object.worldToLocal(out);
        return out;
    }
    node.getWorldPosition(out).sub(chassis.position);
    out.applyQuaternion(_qa.copy(chassis.rotation).invert());
    return out;
}

const HEADLIGHT_SOCKETS = {
    L: ["Socket_Headlight_L", "Socket_Headlight_FL", "Headlight_FL", "Headlight_L"],
    R: ["Socket_Headlight_R", "Socket_Headlight_FR", "Headlight_FR", "Headlight_R"],
} as const;
const NO_OFFSET = new THREE.Vector3();
/** Beam axis: local -Z maps to chassis +Z with a 2° downward pitch; the target sits 1 m down local -Z. */
const HEADLIGHT_QUAT = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -0.035, 1).normalize());
const HEADLIGHT_USERDATA = { kolmoHeadlight: true, kolmoBeamCandela: 2400 } as const;
const attachSpotTarget = (parent: THREE.SpotLight, self: THREE.Object3D) => {
    parent.target = self;
    parent.add(self);
    return () => parent.remove(self);
};

function isHeadlight(node: THREE.Object3D): node is THREE.SpotLight {
    return node instanceof THREE.SpotLight && (node.userData.kolmoHeadlight === true || /headlight|headlamp/i.test(node.name));
}

/** Chassis-body-frame sockets for runtime beams; empty when the asset authors its own headlight SpotLights. */
function headlightSockets(asset: KhrParsedAsset, chassis: KhrParsedBody): readonly (readonly [string, THREE.Vector3])[] {
    let authored = false;
    chassis.object.traverse((node) => { if (isHeadlight(node)) authored = true; });
    if (authored) return [];
    chassis.object.updateMatrix();
    const out: [string, THREE.Vector3][] = [];
    for (const side of ["L", "R"] as const) {
        let socket: THREE.Object3D | null = null;
        for (const name of HEADLIGHT_SOCKETS[side]) {
            socket = findNamed(asset, name);
            if (socket) break;
        }
        if (!socket) continue;
        let under = false;
        for (let p: THREE.Object3D | null = socket; p; p = p.parent) if (p === chassis.object) under = true;
        const local = chassisLocalOffset(socket, chassis, NO_OFFSET);
        // chassisLocalOffset is chassis.object-local when nested; lift it into the body frame.
        if (under) local.applyMatrix4(chassis.object.matrix);
        local.z += 0.035;
        out.push([`Kolmo_Headlight_${side}`, local]);
    }
    return out;
}

export function MountedVehicle({ asset, ...props }: VehicleMountProps & { readonly asset: KhrParsedAsset }): React.JSX.Element {
    const chassis = pickChassis(asset);
    const rig = useMemo(() => readAnchors(asset, chassis), [asset, chassis]);
    const root = asRecord(asset.scene.userData.ecctrl);
    const parts = asset.bodies.filter((body) => body !== chassis);
    const sockets = useMemo(() => headlightSockets(asset, chassis), [asset, chassis]);
    // Live list of beams parented to the chassis body. Runtime <spotLight> ref callbacks commit before
    // EcctrlVehicle's imperative handle (children first), so the list is complete when onVehicleRef runs.
    const headlights = useRef<THREE.SpotLight[]>([]);
    const bindHeadlight = useCallback((spot: THREE.SpotLight | null) => {
        if (!spot) return;
        headlights.current.push(spot);
        return () => {
            const i = headlights.current.indexOf(spot);
            if (i >= 0) headlights.current.splice(i, 1);
        };
    }, []);
    const vehicleHandle = useRef<EcctrlVehicleHandle | null>(null);
    const massReady = useRef(false);
    // React 19 ref callback with cleanup: decorate the ecctrl handle and forward it in one commit.
    // KhrJoint reads chassis.ref in its layout effect, so the body is bound here rather than in a passive effect.
    const onVehicleRef = useCallback((handle: EcctrlVehicleHandle | null) => {
        if (!handle) return;
        vehicleHandle.current = handle;
        chassis.ref.current = handle.body;
        chassis.object.traverse((node) => {
            if (!isHeadlight(node) || headlights.current.includes(node)) return;
            if (node.target.parent !== node) {
                const child = node.children.find((c) => c.name === node.target.name);
                if (child) node.target = child;
                else {
                    node.target.position.set(0, 0, -1);
                    node.add(node.target);
                }
            }
            headlights.current.push(node);
        });
        const next = handle as KolmoVehicleHandle;
        next.asset = asset;
        next.seats = rig.seats;
        next.headlights = headlights.current;
        if (props.assetCell) props.assetCell.current = asset;
        const forwarded = assignHandle(props.vehicleRef, next);
        return () => {
            if (vehicleHandle.current === handle) vehicleHandle.current = null;
            if (chassis.ref.current === handle.body) chassis.ref.current = null;
            if (typeof forwarded === "function") forwarded();
            else assignHandle(props.vehicleRef, null);
        };
    }, [asset, chassis, props.assetCell, props.vehicleRef, rig.seats]);

    useEffect(() => {
        massReady.current = false;
    }, [asset, chassis, props.density]);

    // Once colliders exist, set mass ahead of `TimeControl` (-2) so it holds for the first step and while paused.
    useFrame(() => {
        if (massReady.current) return;
        massReady.current = applyChassisMass(vehicleHandle.current?.body, chassis, props.density);
    }, -3);

    return (
        <group position={props.position} rotation={props.rotation} quaternion={props.quaternion}>
            <primitive object={asset.scene} dispose={null} />
            <EcctrlVehicle
                ref={onVehicleRef}
                colliders={false}
                carConfig={{ ...(asRecord(root?.tune) as Partial<CarConfigType> | null), ...props.carConfig }}
                droneConfig={{ ...(asRecord(root?.droneTune) as Partial<DroneConfigType> | null), ...props.droneConfig }}
                waterConfig={asRecord(root?.water) as Partial<WaterConfigType> | undefined}
                name={chassis.object.name || "Chassis"}
                position={chassis.position.toArray()}
                quaternion={chassis.rotation.toArray()}
                userData={vehicleRayIgnored(chassis.object.userData)}
            >
                <primitive object={chassis.object} />
                {sockets.map(([name, position]) => (
                    <spotLight
                        key={name}
                        ref={bindHeadlight}
                        name={name}
                        userData={HEADLIGHT_USERDATA}
                        color={0xfff6e5}
                        intensity={2400}
                        distance={75}
                        angle={0.255}
                        penumbra={0.68}
                        decay={2}
                        position={position}
                        quaternion={HEADLIGHT_QUAT}
                    >
                        <object3D name={`${name}_Target`} position={[0, 0, -1]} attach={attachSpotTarget} />
                    </spotLight>
                ))}
                {chassis.colliders.map((item, index) => <KhrCollider key={item.name + index} item={item} asset={asset} />)}
                {rig.wheels.map((wheel) => (
                    <ShapeCastWheel
                        key={wheel.name}
                        name={wheel.name}
                        position={wheel.position}
                        quaternion={wheel.quaternion}
                        rayShapeR={wheel.radius}
                        rayLength={wheel.travel}
                        springK={wheel.springK}
                        dampingC={wheel.dampingC}
                        steerWheel={wheel.steer}
                        driveWheel={wheel.drive}
                        brakeWheel={wheel.brake}
                        steerInvert={wheel.steerInvert}
                        driveInvert={wheel.driveInvert}
                        wheelModelRadius={wheel.radius}
                        {...wheel.wheelTuning}
                        showWheelModel
                        wheelModelUpdate
                        {...props.wheelConfig}
                    >
                        {wheel.visual ? <primitive object={wheel.visual} dispose={null} /> : null}
                    </ShapeCastWheel>
                ))}
                {rig.propellers.map((propeller) => (
                    <ThrustPropeller
                        key={propeller.name}
                        name={propeller.name}
                        position={propeller.position}
                        quaternion={propeller.quaternion}
                        maxThrust={propeller.maxThrust}
                        enable={props.disabledPropeller !== propeller.name}
                        debug={false}
                        propellerModelUpdate
                        showPropellerModel
                        {...propeller.propellerTuning}
                        {...props.propellerConfig}
                    >
                        <primitive object={propeller.object} />
                    </ThrustPropeller>
                ))}
                {parts.map((part) => {
                    const invChassis = _chassisQuat.copy(chassis.rotation).invert();
                    const relPos = part.position.clone().sub(chassis.position).applyQuaternion(invChassis);
                    const relQuat = invChassis.clone().multiply(part.rotation);
                    return (
                        <group key={part.object.uuid} position={relPos.toArray()} quaternion={relQuat.toArray()}>
                            <primitive object={part.object} />
                            {part.colliders.map((item, index) => (
                                <KhrCollider key={index} item={item} asset={asset} />
                            ))}
                        </group>
                    );
                })}
            </EcctrlVehicle>
        </group>
    );
}

export function UrlVehicle(props: VehicleMountProps & { readonly src: string }): React.JSX.Element {
    const gltf = useLoader(GLTFLoader, props.src);
    const asset = useMemo(() => readScene(gltf, props.src), [gltf, props.src]);
    return <MountedVehicle {...props} asset={asset} />;
}

export function BufferedVehicle(props: VehicleMountProps & { readonly bytes: ArrayBuffer | Uint8Array }): React.JSX.Element {
    const buffer = props.bytes instanceof Uint8Array
        ? props.bytes.buffer.slice(props.bytes.byteOffset, props.bytes.byteOffset + props.bytes.byteLength) as ArrayBuffer
        : props.bytes;
    const gltf = use(parseGltf(buffer, "vehicle-bytes"));
    const asset = useMemo(() => readScene(gltf, "vehicle-bytes"), [gltf]);
    return <MountedVehicle {...props} asset={asset} />;
}

export function BundleVehicle(props: VehicleMountProps & { readonly bundle: KolmoAssetBundle }): React.JSX.Element {
    const gltf = use(gltfForBundle(props.bundle));
    const asset = useMemo(() => readScene(gltf, props.bundle.scene.name || "vehicle"), [gltf, props.bundle]);
    return <MountedVehicle {...props} asset={asset} />;
}
