import { use, useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import * as THREE from "three";
import { useFrame, useLoader } from "@react-three/fiber";
import { RigidBody, useBeforePhysicsStep, useRapier, type RapierRigidBody } from "@react-three/rapier";
import type { Entity } from "koota";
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
import { wheelJounceLift, type KolmoAssetBundle } from "./cad/bundle.ts";
import { assignHandle } from "./playContext.ts";
import { contactImpulseNs, isGlassSurface, jointFrameAxis, openBound, relativeJointTwist, stepRevoluteLatch, type DoorPhase, type Quat } from "./impact.ts";
import { registerImpactBody, type ImpactKind } from "./vehicleImpact.ts";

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
    seatLocal: THREE.Vector3;
    exitLocal: THREE.Vector3;
    doorName: string | null;
    openAngle: number;
    setDoorOpen(doorIdOrJointName: string, open: boolean): void;
    toggleDoor(doorIdOrJointName: string): void;
    hingeAngle(name?: string): number | null;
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
    /** Copy of the authored tire at the origin, so the suspension node poses it once. */
    readonly visual?: THREE.Object3D;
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

function asQuat(value: { x: number; y: number; z: number; w: number }): Quat {
    return value;
}

function DoorLatch({ link, open }: { link: KhrParsedJoint; open: boolean }): null {
    const { rapier } = useRapier();
    const phase = useRef<DoorPhase>(open ? "opening" : "closed");
    useEffect(() => {
        phase.current = open ? "opening" : phase.current === "closed" ? "closed" : "closing";
    }, [open]);
    useFrame(() => {
        const joint = link.ref.current;
        if (!(joint instanceof rapier.RevoluteImpulseJoint)) return;
        const drive = link.drives[0];
        const stepped = stepRevoluteLatch({
            joint,
            phase: phase.current,
            axisIndex: link.axis,
            frameA: asQuat(link.a.quaternion),
            frameB: asQuat(link.b.quaternion),
            bounds: link.bounds,
            stiffness: Math.min(drive?.stiffness ?? 48, 90),
            damping: Math.max(drive?.damping ?? 10, 8),
            motorModel: rapier.MotorModel.AccelerationBased,
        });
        phase.current = stepped.phase;
    });
    return null;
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

/** The body a chassis joint swings. Authoring tools put the chassis on either end. */
function hingedPart(link: KhrParsedJoint, chassis: KhrParsedBody): KhrParsedBody {
    return link.first === chassis ? link.second : link.first;
}

function doorLink(asset: KhrParsedAsset, chassis: KhrParsedBody, name: string | null | undefined): KhrParsedJoint | undefined {
    const revolute = asset.joints.filter((link) => link.axis !== undefined && !link.spherical && (link.axis ?? 0) >= 3);
    if (name) {
        const match = revolute.find((link) => link.name === name || hingedPart(link, chassis).object.name === name);
        if (match) return match;
    }
    return revolute.find((link) => /door/i.test(link.name) || /door/i.test(hingedPart(link, chassis).object.name)) ?? revolute[0];
}

function BindChassisRef({ chassis, handleRef }: { chassis: KhrParsedBody; handleRef: { readonly current: EcctrlVehicleHandle | null } }): null {
    useEffect(() => {
        const body = handleRef.current?.body;
        if (body) chassis.ref.current = body;
    });
    return null;
}

function hingeAngleOf(link: KhrParsedJoint | undefined): number | null {
    const joint = link?.ref.current;
    if (!link || !joint || typeof joint.body1 !== "function") return null;
    const axis = { x: 0, y: 0, z: 0 };
    jointFrameAxis(link.axis, { set(x, y, z) { axis.x = x; axis.y = y; axis.z = z; } });
    return relativeJointTwist(joint.body1().rotation(), link.a.quaternion, joint.body2().rotation(), link.b.quaternion, axis);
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
    const links = asset.joints.filter((joint) => joint.first === chassis || joint.second === chassis);
    const parts = asset.bodies.filter((body) => body !== chassis);
    const vehicleHandle = useRef<EcctrlVehicleHandle | null>(null);
    const onVehicleRef = useCallback((handle: EcctrlVehicleHandle | null) => {
        vehicleHandle.current = handle;
        // KhrJoint reads chassis.ref during its layout effect. The copy in publish() is a passive
        // effect and runs too late, so the hinge is skipped and the panel is a free body.
        if (handle?.body) chassis.ref.current = handle.body;
    }, [chassis]);

    const openDoorsRef = useRef(openDoors);
    openDoorsRef.current = openDoors;
    const toggleDoor = useCallback((name: string) => {
        setDoorOpen(name, !openDoorsRef.current.has(name));
    }, [setDoorOpen]);
    const massReady = useRef(false);
    const { world } = useRapier();
    const bindings = asRecord(root?.ecctrl) ?? root;
    const doorName = typeof bindings?.doorJoint === "string" ? bindings.doorJoint : null;

    const publish = useCallback(() => {
        const handle = vehicleHandle.current;
        const body = handle?.body ?? null;
        if (!handle || !body) return false;
        if (!massReady.current) {
            if (!applyChassisMass(body, chassis, props.density)) return false;
            massReady.current = true;
        }
        chassis.ref.current = body;
        const link = doorLink(asset, chassis, doorName);
        const next = handle as KolmoVehicleHandle;
        next.asset = asset;
        next.seats = rig.seats;
        next.seatLocal = chassisLocalOffset(
            findNamed(asset, typeof bindings?.seatNode === "string" ? bindings.seatNode : "Socket_DriverSeat"),
            chassis,
            new THREE.Vector3(0.05, 0.2, 0),
        );
        next.exitLocal = chassisLocalOffset(
            findNamed(asset, typeof bindings?.exitNode === "string" ? bindings.exitNode : "Socket_DriverExit"),
            chassis,
            new THREE.Vector3(1.4, 0.2, 0),
        );
        next.doorName = link ? hingedPart(link, chassis).object.name : doorName;
        next.openAngle = typeof bindings?.doorOpenAngle === "number" ? bindings.doorOpenAngle : openBound(link?.bounds);
        next.setDoorOpen = setDoorOpen;
        next.toggleDoor = toggleDoor;
        next.hingeAngle = (name?: string) => hingeAngleOf(doorLink(asset, chassis, name ?? next.doorName));
        if (props.assetCell) props.assetCell.current = asset;
        assignHandle(props.vehicleRef, next);
        return true;
    }, [asset, bindings, chassis, doorName, props.assetCell, props.density, props.vehicleRef, rig.seats, setDoorOpen, toggleDoor]);

    useEffect(() => {
        massReady.current = false;
    }, [asset, chassis, props.density]);

    useEffect(() => {
        publish();
        const cleanups: Array<() => void> = [];
        const bind = (body: RapierRigidBody | null | undefined, kind: ImpactKind, name: string, object: THREE.Object3D) => {
            if (!body) return;
            cleanups.push(registerImpactBody(body, {
                kind,
                name,
                object,
                cracks: 0,
                getEntity: () => props.entityCell?.current ?? null,
                getVehicle: () => vehicleHandle.current as import("./vehicleImpact.ts").ImpactVehicle | null,
                getChassis: () => vehicleHandle.current?.body ?? null,
            }));
        };
        bind(vehicleHandle.current?.body, "panel", chassis.object.name || "Chassis", chassis.object);
        for (const part of parts) {
            const glass = isGlassSurface(part.object.name, part.object.userData);
            const door = /door/i.test(part.object.name);
            bind(part.ref.current, glass ? "glass" : door ? "door" : "panel", part.object.name, part.object);
        }
        return () => {
            for (const cleanup of cleanups) cleanup();
        };
    }, [chassis.object, parts, props.entityCell, publish]);

    useBeforePhysicsStep(() => {
        if (!massReady.current) publish();
    });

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
                    name={part.object.name}
                    userData={vehicleRayIgnored(part.object.userData)}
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
                                const ecctrl = asRecord(part.object.userData.ecctrl);
                                const breakaway = asRecord(part.object.userData.breakaway);
                                const limit = typeof ecctrl?.unlatchImpulseNs === "number"
                                    ? ecctrl.unlatchImpulseNs
                                    : typeof breakaway?.latchImpulseNs === "number"
                                        ? breakaway.latchImpulseNs
                                        : undefined;
                                if (typeof limit === "number" && contactImpulseNs(payload.totalForceMagnitude, world.timestep) >= limit) {
                                    setDoorOpen(part.object.name, true);
                                }
                            }}
                        />
                    ))}
                </RigidBody>
            ))}
            <BindChassisRef chassis={chassis} handleRef={vehicleHandle} />
            {links.map((link) => {
                const part = hingedPart(link, chassis).object.name;
                return (
                    <group key={link.index}>
                        <KhrJoint link={link} />
                        <DoorLatch link={link} open={openDoors.has(part) || (link.name !== "" && openDoors.has(link.name))} />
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
