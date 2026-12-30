import { placeFeet } from "../people/driverPose.ts";
import { peerTemplate } from "./protocol.ts";
import { resolveVehicleSockets } from "../ecs/actions.ts";
import { useImperativeHandle, useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useQuery, useTrait, useWorld } from "koota/react";
import { trait, type Entity } from "koota";
import * as THREE from "three";
import { getDefaultActorPersonBundle, measureActorBundle, buildActorIkRig, stepActorIkAndFingers, generateHumanoidLocomotionClips, actorHalfHeightForStature, ACTOR_RADIUS, ACTOR_FLOAT_HEIGHT, discoverHumanoidBones, generateHumanoidDrivingClip } from "../Actor.tsx";
import { useClonedKhrBundle, usePlay } from "../playContext.ts";
import { doorTransition, ease } from "../ecs/doorTransition.ts";
import { PilotLink, VehicleTrait } from "../ecs/traits.ts";
import type { KolmoVehicleHandle } from "../vehicleMount.tsx";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import type { KolmoRoomClient } from "./roomClient.ts";
import type { PeerPose, PeerWheelSchema } from "./protocol.ts";
import type { z } from "zod";

type WheelPose = z.infer<typeof PeerWheelSchema>;
const RemotePeer = trait(() => ({ pose: null as PeerPose | null }));
// Only the choice of model is reactive. The animation reads the current pose directly.
const RemoteModel = trait({ vehicleId: "", templateId: "" });

// A peer can leave and re-enter the same vehicle. Bind to the mounted
// clone, since template identity alone does not track its lifetime.
function driverSockets(scene: THREE.Object3D) {
    const door = scene.getObjectByName("door_fl");
    const steering = scene.getObjectByName("steering_wheel");
    return {
        door, steering,
        latch: door?.getObjectByName("IK_DoorHandle_FL"),
        left: steering?.getObjectByName("IK_Hand_Steer_L"),
        right: steering?.getObjectByName("IK_Hand_Steer_R"),
        foot: {
            left: scene.getObjectByName("IK_Foot_L") ?? null,
            right: scene.getObjectByName("IK_Foot_R") ?? null,
        },
    };
}

function RemoteVehicle({ template, wheelNodes, missing, sockets }: {
    sockets: React.Ref<ReturnType<typeof driverSockets>>;
    missing?:ReadonlySet<string>;
    template: KolmoAssetBundle;
    wheelNodes: Map<string, THREE.Group>;
}): React.JSX.Element {
    const bundle = useClonedKhrBundle(template);
    useImperativeHandle(sockets, () => driverSockets(bundle.scene), [bundle]);
    const visual = useMemo(() => {
        const chassis = bundle.bodies.find((body) => body.joint === null) ?? bundle.bodies[0];
        const position = new THREE.Vector3();
        const rotation = new THREE.Quaternion();
        bundle.scene.updateMatrixWorld(true);
        if (chassis) {
            chassis.object.getWorldPosition(position);
            chassis.object.getWorldQuaternion(rotation);
        }
        rotation.invert();
        position.negate().applyQuaternion(rotation);
        const wheels = bundle.wheels.map((wheel) => {
            const node = wheel.object.clone(true);
            node.position.set(0, 0, 0);
            node.quaternion.identity();
            node.visible = true;
            wheel.object.visible = false;
            return { name: wheel.nodeName, node };
        });
        return { position, rotation, wheels };
    }, [bundle]);
    useEffect(() => {
        for(const part of bundle.bodies) part.object.visible=!missing?.has(part.object.name);
        const engine=bundle.scene.getObjectByName("engine");
        if(engine)engine.visible=!missing?.has("engine");
    },[bundle,missing]);
    return <>
        <group position={visual.position} quaternion={visual.rotation}>
            <primitive object={bundle.scene} dispose={null} />
        </group>
        {visual.wheels.map(({ name, node }) => !missing?.has(name) && (
            <group key={name} ref={(group) => {
                if (group) wheelNodes.set(name, group);
                else wheelNodes.delete(name);
            }}>
                <primitive object={node} dispose={null} />
            </group>
        ))}
    </>;
}

function PeerView({ entity, vehicles, avatar,missing }: {
    missing?:ReadonlyMap<string,ReadonlySet<string>>;
    entity: Entity;
    vehicles: Readonly<Record<string, KolmoAssetBundle>>;
    avatar: KolmoAssetBundle;
}): React.JSX.Element {
    const root = useRef<THREE.Group>(null);
    const sockets = useRef<ReturnType<typeof driverSockets>>(null);
    const mount = useRef<THREE.Group>(null);
    const wheelNodes = useMemo(() => new Map<string, THREE.Group>(), []);
    const first = useTrait(entity, RemoteModel);
    const template = peerTemplate(vehicles, first?.templateId || first?.vehicleId);
    const socket = useMemo(() => template ? resolveVehicleSockets(template).seatOffset : undefined, [template]);
    const bundle = useClonedKhrBundle(avatar);
    const rig = useMemo(() => {
        const metrics = measureActorBundle(bundle);
        const rest = metrics.hip.clone();
        rest.y += metrics.soleOffsetY - actorHalfHeightForStature(metrics.heightM) - ACTOR_RADIUS - ACTOR_FLOAT_HEIGHT;
        const ik = buildActorIkRig(bundle.scene);
        const bones = discoverHumanoidBones(bundle.scene);
        const mixer = new THREE.AnimationMixer(bundle.scene);
        const [idle, walk] = bones ? generateHumanoidLocomotionClips(bones) : [];
        return { ik, mixer, rest, offset: metrics.hip.negate(),
            drive: bones && mixer.clipAction(generateHumanoidDrivingClip(bones)),
            idle: idle && mixer.clipAction(idle), walk: walk && mixer.clipAction(walk) };
    }, [bundle]);
    useEffect(() => {
        rig.idle?.play();
        rig.walk?.play();
        rig.drive?.play();
        return () => { rig.mixer.stopAllAction(); };
    }, [rig]);
    const scratch = useMemo(() => ({ position: new THREE.Vector3(), rotation: new THREE.Quaternion(),
        seen: undefined as string | null | undefined, progress: 0, angle: 0 }), []);
    useFrame((_, delta) => {
        const pose = entity.isAlive() ? entity.get(RemotePeer)?.pose : null;
        const group = root.current, hip = mount.current;
        if (!pose || !group || !hip || peerTemplate(vehicles, pose.templateId ?? pose.vehicleId) !== template) return;
        const alpha = scratch.seen !== pose.vehicleId ? 1 : 1 - Math.exp(-18 * Math.min(delta, 0.1));
        scratch.seen = pose.vehicleId;
        scratch.position.fromArray(pose.position);
        const walking = !pose.vehicleId && alpha < 1 && scratch.position.distanceToSquared(group.position) > 0.001;
        group.position.lerp(scratch.position, alpha);
        group.quaternion.slerp(scratch.rotation.fromArray(pose.quaternion).normalize(), alpha);
        const p = pose.vehicleId ? pose.progress ?? 1 : 0;
        const seat = pose.phase === "seated" && socket ? socket : pose.seatOffset ?? socket;
        hip.position.lerp(seat ? scratch.position.fromArray(seat) : rig.rest, alpha);
        hip.quaternion.slerp(pose.seatRotation ? scratch.rotation.fromArray(pose.seatRotation).normalize() : scratch.rotation.identity(), alpha);
        scratch.progress += (p - scratch.progress) * alpha;
        scratch.angle += ((pose.door ?? 0) - scratch.angle) * alpha;
        const blend = ease((scratch.progress - 0.05) / 0.8);
        rig.drive?.setEffectiveWeight(blend);
        rig.walk?.setEffectiveWeight(walking ? 1 : 0);
        rig.idle?.setEffectiveWeight(walking ? 0 : 1 - blend);
        rig.ik.steering?.left?.restore();
        rig.ik.steering?.right?.restore();
        rig.mixer.update(delta);
        if (!template || !sockets.current) return;
        const { door, latch, steering, left, right, foot } = sockets.current;
        if (door) door.rotation.y = -scratch.angle;
        if (steering && pose.steering)
            steering.quaternion.slerp(scratch.rotation.fromArray(pose.steering).normalize(), alpha);
        if (pose.phase && pose.phase !== "seated" && scratch.progress < .5 && door?.visible && latch) {
            const pull = ease(scratch.angle / .7) * (1 - ease(scratch.progress / .5));
            stepActorIkAndFingers({ rig: rig.ik, rightHandTarget: latch, ikWeight: pull,
                fingerWeight: pull, fingerPose: "forend_vertical" });
        }
        if (scratch.progress > 0) placeFeet(rig.ik, foot, hip, scratch.progress, group, template);
        const reach = ease((scratch.progress - .55) / .45);
        if (reach > 0 && (left || right)) {
            if (left && right && rig.ik.steering?.left && rig.ik.steering.right) {
                rig.ik.steering.left.apply(left, reach);
                rig.ik.steering.right.apply(right, reach);
            } else {
                stepActorIkAndFingers({ rig: rig.ik, leftHandTarget: left, rightHandTarget: right,
                    ikWeight: reach, fingerWeight: reach, fingerPose: "forend_vertical" });
            }
        }
        for (const wheel of pose.wheels ?? []) {
            const node = wheelNodes.get(wheel.name);
            if (!node) continue;
            node.position.lerp(scratch.position.fromArray(wheel.position), alpha);
            node.quaternion.slerp(scratch.rotation.fromArray(wheel.quaternion).normalize(), alpha);
        }
    });
    return <group ref={root} name="RoomPeer">
        {template && <RemoteVehicle sockets={sockets} missing={missing?.get(first?.vehicleId??"")} key={template.scene.uuid} template={template} wheelNodes={wheelNodes} />}
        <group ref={mount} name="PeerRig"><group position={rig.offset}><primitive object={bundle.scene} dispose={null} /></group></group>
    </group>;
}

/** Bridges room events to ECS entities and sends local poses at 10 Hz. */
export function PeerScene({ client, vehicles, avatar,missing }: {
    missing?:ReadonlyMap<string,ReadonlySet<string>>;
    client: KolmoRoomClient;
    avatar?: KolmoAssetBundle | null;
    vehicles: Readonly<Record<string, KolmoAssetBundle>>;
}): React.JSX.Element {
    const world = useWorld();
    const play = usePlay();
    const templates=useMemo(()=>new Map(Object.entries(vehicles).map(([id,bundle])=>[bundle,id])),[vehicles]);
    const peers = useMemo(() => new Map<string, Entity>(), [client]);
    const members = useQuery(RemotePeer, RemoteModel);
    const elapsed = useRef(0);
    const scratch = useMemo(() => ({
        position: new THREE.Vector3(), rotation: new THREE.Quaternion(),
        inverse: new THREE.Quaternion(), origin: new THREE.Vector3(),
    }), []);

    useEffect(() => {
        const accept = (pose: PeerPose) => {
            const existing = peers.get(pose.peerId);
            if (existing?.isAlive()) {
                const data = existing.get(RemotePeer)!;
                const previous = data.pose;
                data.pose = pose;
                if (previous?.vehicleId !== pose.vehicleId || previous?.templateId !== pose.templateId)
                    existing.set(RemoteModel, { vehicleId: pose.vehicleId ?? "", templateId: pose.templateId ?? "" });
                return;
            }
            peers.set(pose.peerId, world.spawn(RemotePeer({ pose }), RemoteModel({
                vehicleId: pose.vehicleId ?? "", templateId: pose.templateId ?? "",
            })));
        };
        for (const pose of client.getPeers().values()) accept(pose);
        const unsubscribe = client.subscribe((message) => {
            if (message.type === "peer:pose") accept(message.pose);
            if (message.type === "peer:left") {
                const entity = peers.get(message.peerId);
                if (entity?.isAlive()) entity.destroy();
                peers.delete(message.peerId);
            }
        });
        return () => {
            unsubscribe();
            for (const entity of peers.values()) if (entity.isAlive()) entity.destroy();
            peers.clear();
        };
    }, [client, peers, world]);

    useFrame((_, delta) => {
        if (play.paused) return;
        elapsed.current += delta;
        if (elapsed.current < 0.1) return;
        elapsed.current %= 0.1;
        const player = play.playerRef.current;
        if (!player) return;
        const data = player.targetFor(PilotLink)?.get(VehicleTrait);
        const vehicleId = data?.id ?? null;
        const vehicle = data?.handle as KolmoVehicleHandle | undefined;
        if (vehicle?.body) {
            const p = vehicle.body.translation();
            const q = vehicle.body.rotation();
            scratch.origin.set(p.x, p.y, p.z);
            scratch.inverse.set(q.x, q.y, q.z, q.w).invert();
            const wheels: WheelPose[] = [];
            for (const [name, node] of vehicle.visualWheelNodes ?? []) {
                node.getWorldPosition(scratch.position).sub(scratch.origin).applyQuaternion(scratch.inverse);
                node.getWorldQuaternion(scratch.rotation).premultiply(scratch.inverse);
                wheels.push({ name, position: scratch.position.toArray(), quaternion: scratch.rotation.toArray() });
            }
            const templateId = data?.bundle?templates.get(data.bundle):undefined;
            const transition = doorTransition(world, player);
            const seatOffset = transition ? transition.hip.toArray() : data ? [...data.seatOffset] as [number, number, number] : undefined;
            client.sendPeerPose({ peerId: "local", position: [p.x, p.y, p.z], quaternion: [q.x, q.y, q.z, q.w], vehicleId, wheels,
                templateId, seatIndex: 0, seatOffset, seatRotation: transition?.rotation.toArray(),
                progress: transition?.progress ?? 1, door: vehicle.driverDoorAngle?.(),
                steering: vehicle.steeringWheel?.quaternion.toArray(), phase: transition && !transition.done
                    ? transition.direction === "enter" ? "entering" : "exiting" : "seated" });
            return;
        }
        const body = play.actorRef.current?.body;
        if (!body) return;
        const p = body.translation();
        const q = body.rotation();
        client.sendPeerPose({ peerId: "local", position: [p.x, p.y, p.z], quaternion: [q.x, q.y, q.z, q.w], vehicleId: null });
    });
    return <>{members.map((entity) => <PeerView missing={missing} key={entity.id()} entity={entity} vehicles={vehicles} avatar={avatar ?? getDefaultActorPersonBundle()} />)}</>;
}
