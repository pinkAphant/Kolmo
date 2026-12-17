import { use, useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import * as THREE from "three";
import { useFrame, useLoader } from "@react-three/fiber";
import { RigidBody, useRapier } from "@react-three/rapier";
import type { RevoluteImpulseJoint } from "@dimforge/rapier3d-compat";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    KhrCollider,
    KhrJoint,
    applyBodyMotion,
    readScene,
    type KhrParsedAsset,
    type KhrParsedBody,
    type KhrParsedJoint,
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
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { assignHandle } from "./playContext.ts";

const loader = new GLTFLoader();
const gltfCache = new WeakMap<object, Promise<GLTF>>();
const bytesCache = new Map<ArrayBuffer, Promise<GLTF>>();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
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
    setDoorOpen(doorIdOrJointName: string, open: boolean): void;
    toggleDoor(doorIdOrJointName: string): void;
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
}

function readAnchors(asset: KhrParsedAsset, chassis: KhrParsedBody): { wheels: Anchor[]; propellers: Anchor[]; seats: VehicleSeat[] } {
    asset.scene.updateMatrixWorld(true);
    const wheels: Anchor[] = [];
    const propellers: Anchor[] = [];
    const seats: VehicleSeat[] = [];
    asset.scene.traverse((object) => {
        const data = asRecord(object.userData.ecctrl);
        if (!data) return;
        chassis.object.worldToLocal(object.getWorldPosition(_local));
        _chassisQuat.copy(chassis.object.getWorldQuaternion(_chassisQuat)).invert();
        _worldQuat.copy(object.getWorldQuaternion(_worldQuat)).premultiply(_chassisQuat);
        const position: [number, number, number] = [_local.x, _local.y, _local.z];
        const quaternion: [number, number, number, number] = [_worldQuat.x, _worldQuat.y, _worldQuat.z, _worldQuat.w];
        if (typeof data.radius === "number") {
            wheels.push({
                name: object.name || "wheel",
                object, position, quaternion,
                radius: data.radius,
                travel: typeof data.travel === "number" ? data.travel : 0.12,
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

function DoorLatch({ link, open }: { link: KhrParsedJoint; open: boolean }): null {
    const { rapier } = useRapier();
    const phase = useRef<"closed" | "opening" | "closing">(open ? "opening" : "closed");
    useEffect(() => {
        phase.current = open ? "opening" : "closing";
    }, [open]);
    useFrame(() => {
        const joint = link.ref.current;
        if (!(joint instanceof rapier.RevoluteImpulseJoint)) return;
        const revolute = joint as RevoluteImpulseJoint;
        const drive = link.drives[0];
        const stiffness = drive?.stiffness ?? 120;
        const damping = drive?.damping ?? 12;
        const min = link.bounds?.[0] ?? 0;
        const max = link.bounds?.[1] ?? min;
        if (phase.current === "closed") {
            revolute.setLimits(0, 0);
            revolute.configureMotorPosition(0, 0, 0);
            return;
        }
        if (phase.current === "opening") {
            revolute.setLimits(min, max);
            revolute.configureMotorPosition(max, stiffness, damping);
            return;
        }
        revolute.configureMotorPosition(0, stiffness, damping);
        const a = revolute.body1().rotation();
        const b = revolute.body2().rotation();
        _qa.set(a.x, a.y, a.z, a.w).invert();
        _qb.set(b.x, b.y, b.z, b.w);
        _qa.multiply(_qb);
        if (Math.abs(2 * Math.atan2(_qa.x, _qa.w)) < 0.02) {
            revolute.setLimits(0, 0);
            revolute.configureMotorPosition(0, 0, 0);
            phase.current = "closed";
        }
    });
    return null;
}

export function MountedVehicle({ asset, ...props }: VehicleMountProps & { readonly asset: KhrParsedAsset }): React.JSX.Element {
    const chassis = pickChassis(asset);
    const rig = useMemo(() => readAnchors(asset, chassis), [asset, chassis]);
    const [openDoors, setOpenDoors] = useState<ReadonlySet<string>>(() => new Set());
    const root = asRecord(asset.scene.userData.ecctrl);
    const setDoorOpen = useCallback((name: string, open: boolean) => {
        setOpenDoors((current) => {
            const next = new Set(current);
            if (open) next.add(name);
            else next.delete(name);
            return next;
        });
    }, []);
    const vehicleHandle = useRef<EcctrlVehicleHandle | null>(null);
    const onVehicleRef = useCallback((handle: EcctrlVehicleHandle | null) => {
        vehicleHandle.current = handle;
    }, []);

    useEffect(() => {
        let stop = false;
        let tries = 0;
        const publish = () => {
            if (stop || tries++ > 200) return;
            const handle = vehicleHandle.current;
            const body = handle?.body;
            if (!handle || !body || !applyChassisMass(body, chassis, props.density)) {
                setTimeout(publish, 0);
                return;
            }
            chassis.ref.current = body;
            const next = handle as KolmoVehicleHandle;
            next.asset = asset;
            next.seats = rig.seats;
            next.setDoorOpen = setDoorOpen;
            next.toggleDoor = (name: string) => setDoorOpen(name, !openDoors.has(name));
            assignHandle(props.vehicleRef, next);
        };
        publish();
        return () => { stop = true; };
    }, [asset, chassis, openDoors, props.density, props.vehicleRef, rig.seats, setDoorOpen]);

    useEffect(() => {
        for (const wheel of rig.wheels) wheel.object.removeFromParent();
        for (const propeller of rig.propellers) propeller.object.removeFromParent();
    }, [rig]);

    const links = asset.joints.filter((joint) => joint.first === chassis || joint.second === chassis);
    const parts = asset.bodies.filter((body) => body !== chassis);

    return (
        <group position={props.position} rotation={props.rotation} quaternion={props.quaternion}>
            <primitive object={asset.scene} dispose={null} />
            <EcctrlVehicle
                ref={onVehicleRef}
                colliders={false}
                carConfig={{ ...(asRecord(root?.tune) as Partial<CarConfigType> | null), ...props.carConfig }}
                droneConfig={{ ...(asRecord(root?.droneTune) as Partial<DroneConfigType> | null), ...props.droneConfig }}
                waterConfig={asRecord(root?.water) as Partial<WaterConfigType> | undefined}
                position={chassis.position.toArray()}
                quaternion={chassis.rotation.toArray()}
            >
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
                        wheelModelUpdate
                        showWheelModel
                        {...props.wheelConfig}
                    >
                        <primitive object={wheel.object} />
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
                        propellerModelUpdate
                        showPropellerModel
                        {...props.propellerConfig}
                    >
                        <primitive object={propeller.object} />
                    </ThrustPropeller>
                ))}
            </EcctrlVehicle>
            {parts.map((part) => (
                <RigidBody
                    key={part.object.uuid}
                    ref={part.ref}
                    colliders={false}
                    type={part.motion?.isKinematic ? "kinematicVelocity" : "dynamic"}
                    position={part.position.toArray()}
                    quaternion={part.rotation.toArray()}
                    gravityScale={part.motion?.gravityFactor ?? 1}
                >
                    <primitive object={part.object} />
                    {part.colliders.map((item, index) => (
                        <KhrCollider
                            key={index}
                            item={item}
                            asset={asset}
                            onContactForce={(payload) => {
                                const limit = asRecord(part.object.userData.ecctrl)?.unlatchImpulseNs;
                                if (typeof limit === "number" && payload.totalForceMagnitude > limit) setDoorOpen(part.object.name, true);
                            }}
                        />
                    ))}
                </RigidBody>
            ))}
            {links.map((link) => {
                const name = link.name || link.second.object.name;
                return (
                    <group key={link.index}>
                        <KhrJoint link={link} />
                        <DoorLatch link={link} open={openDoors.has(name) || openDoors.has(link.second.object.name)} />
                    </group>
                );
            })}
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
