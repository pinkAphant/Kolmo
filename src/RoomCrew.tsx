import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { AnimationMixer, Quaternion, type Group } from "three";
import { trait, type Entity } from "koota";
import { useQuery, useWorld } from "koota/react";
import { disposeKhrBundle } from "@khr3/core";
import { seedFrom } from "@khr3/roads";
import { compilePersonBundle } from "./people/index.ts";
import { readPilotTelemetry, TransformTrait, type PilotLiveTelemetry } from "./ecs/headless.ts";
import type { KolmoRoomClient } from "./net/roomClient.ts";
import { useStrictModeDispose } from "./playContext.ts";

const CrewMember = trait({ id: "", seen: 0, riding: false });

function CrewAvatar({ entity }: { entity: Entity }) {
    const root = useRef<Group>(null);
    const rig = useMemo(() => {
        const seed = seedFrom(entity.get(CrewMember)!.id);
        const bundle = compilePersonBundle({ seed }, [{ preset: "vest" }, { preset: "cargo-pants" }]);
        const mixer = new AnimationMixer(bundle.scene);
        const actions = ["Idle_Loop", "Jog_Fwd_Loop", "Driving_Loop"].map((name) =>
            mixer.clipAction(bundle.scene.animations.find((c) => c.name === name)!),
        );
        return { bundle, mixer, actions, q: new Quaternion(), current: -1 };
    }, [entity]);
    useStrictModeDispose(rig, (r) => {
        r.mixer.stopAllAction();
        r.mixer.uncacheRoot(r.bundle.scene);
        disposeKhrBundle(r.bundle, { disposeTemplate: true });
    });
    useFrame((_, dt) => {
        const node = root.current;
        if (!node || !entity.isAlive()) return;
        const p = entity.get(TransformTrait)!;
        const riding = entity.get(CrewMember)!.riding;
        const t = rig.current < 0 ? 1 : 1 - Math.exp(-16 * dt);
        const v = node.position;
        const next = riding ? 2 : Math.hypot(p.x - v.x, p.z - v.z) > 0.09 ? 1 : 0;
        v.set(v.x + (p.x - v.x) * t, v.y + (p.y - (riding ? 0.25 : 0.9) - v.y) * t, v.z + (p.z - v.z) * t);
        node.quaternion.slerp(rig.q.set(p.qx, p.qy, p.qz, p.qw).normalize(), t);
        if (rig.current !== next) {
            rig.actions[rig.current]?.fadeOut(0.15);
            rig.actions[next]!.reset().fadeIn(0.15).play();
            rig.current = next;
        }
        rig.mixer.update(dt);
    });
    // No Rapier body or player damage target. Vehicle simulation stays local.
    return (
        <group ref={root}>
            <primitive object={rig.bundle.scene} />
        </group>
    );
}

export function RoomCrew({ client }: { client: RefObject<KolmoRoomClient | null> }) {
    const world = useWorld();
    const crew = useQuery(CrewMember, TransformTrait);
    const scratch = useRef<PilotLiveTelemetry | undefined>(undefined);
    const next = useRef(0);
    const peers = useRef(new Map<string, Entity>());
    useEffect(() => {
        const byId = peers.current;
        return () => {
            for (const e of byId.values()) if (e.isAlive()) e.destroy();
            byId.clear();
        };
    }, [world]);
    useFrame(() => {
        const room = client.current;
        const now = performance.now();
        if (!room || now < next.current) return;
        next.current = now + 100;
        const tel = (scratch.current = readPilotTelemetry(world, scratch.current));
        room.sendPeerPose({
            peerId: "local",
            position: tel.position,
            quaternion: tel.quaternion,
            vehicleId: tel.mode === "foot" ? null : tel.vehicleLabel,
        });
        for (const [id, pose] of room.drainPeerPoses()) {
            let e = peers.current.get(id);
            if (!e) {
                e = world.spawn(CrewMember({ id }), TransformTrait);
                peers.current.set(id, e);
            }
            e.set(CrewMember, { seen: now, riding: pose.vehicleId !== null });
            const [x, y, z] = pose.position,
                [qx, qy, qz, qw] = pose.quaternion;
            e.set(TransformTrait, { x, y, z, qx, qy, qz, qw });
        }
        for (const [id, e] of peers.current) {
            if (now - e.get(CrewMember)!.seen < 5000) continue;
            peers.current.delete(id);
            e.destroy();
        }
    });
    return (
        <>
            {crew.map((e) => (
                <CrewAvatar key={e} entity={e} />
            ))}
        </>
    );
}
