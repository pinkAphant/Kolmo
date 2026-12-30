import type { Entity, World } from "koota";
import { ActorTrait, PilotInputTrait } from "./traits.ts";
import { pilotInput } from "./pilotInput.ts";
import { Quaternion, Vector3 } from "three";

export const DOOR_OPEN_TIME = 0.22;
export const DOOR_STEP_TIME = 0.7;
export const DOOR_CLOSE_TIME = 0.28;
export const DOOR_ANGLE = Math.PI / 3;

type Direction = "enter" | "exit";
type Point = readonly [number, number, number];

export function ease(t: number): number {
    t = Math.max(0, Math.min(1, t));
    return t * t * (3 - 2 * t);
}

/** One simulation clock for the motor, rig, controls and network. */
export class DoorTransition {
    elapsed = 0;
    readonly outside = new Vector3();
    readonly facing = new Quaternion();
    private readonly doorway = new Quaternion();
    private readonly up = new Vector3(0,1,0);
    readonly step = new Vector3();
    readonly hip = new Vector3();
    readonly rotation = new Quaternion();
    readonly identity = new Quaternion();
    readonly direction: Direction;
    constructor(direction: Direction, exit: Point, seat: Point, handle?: Point, step?: Point) {
        this.direction = direction;
        this.outside.fromArray(exit);
        if (step) this.step.fromArray(step);
        else this.step.set(handle?.[0] ?? seat[0] + 0.62, seat[1], handle?.[2] ?? seat[2] - 0.28);
    }

    get phase() {
        if (this.elapsed < DOOR_OPEN_TIME) return "opening";
        if (this.elapsed < DOOR_OPEN_TIME + DOOR_STEP_TIME) return "sliding";
        if (this.elapsed < DOOR_OPEN_TIME + DOOR_STEP_TIME + DOOR_CLOSE_TIME) return "closing";
        return "latched";
    }
    get done() { return this.phase === "latched"; }
    get progress() {
        const t = ease((this.elapsed - DOOR_OPEN_TIME) / DOOR_STEP_TIME);
        return this.direction === "enter" ? t : 1 - t;
    }
    get target() {
        if (this.done) return 0;
        // Lead the damped motor so the physical panel reaches the stop by 220 ms.
        return DOOR_ANGLE * ease(this.elapsed / 0.08)
            * (1 - ease((this.elapsed - DOOR_OPEN_TIME - DOOR_STEP_TIME) / 0.11));
    }
    advance(dt: number) { this.elapsed += Math.max(0, dt); }

    sample(seat: Point, standingHip: Vector3) {
        const t = this.progress, u = 1 - t;
        // Duck before crossing the sill. Stay aft of the outward-swinging panel.
        const a = u ** 3, b = 3 * u * u * t, c = 3 * u * t * t, d = t ** 3;
        // Turn to the actual handle before lowering the hips. Reverse the same
        // turn as the driver gets clear of the sill on exit.
        const yaw = Math.atan2(this.step.x-this.outside.x,this.step.z-this.outside.z);
        this.doorway.setFromAxisAngle(this.up,yaw);
        const approach = this.direction==="enter" ? this.elapsed : DOOR_OPEN_TIME+DOOR_STEP_TIME+DOOR_CLOSE_TIME-this.elapsed;
        this.rotation.copy(this.facing).slerp(this.doorway,ease(approach/DOOR_OPEN_TIME))
            .slerp(this.identity,ease((t-.1)/.82));
        this.hip.copy(standingHip).applyQuaternion(this.facing).add(this.outside).multiplyScalar(a);
        this.hip.x += b * (this.step.x + 0.55) + c * this.step.x + d * seat[0];
        this.hip.y += b * (seat[1] + 0.07) + c * (seat[1] - 0.04) + d * seat[1];
        this.hip.z += b * this.step.z + c * seat[2] + d * seat[2];
        return this.hip;
    }
}

export function startDoorTransition(world: World, door: DoorTransition, actor: Entity) {
    if (world.has(actor)) pilotInput(actor).door = door;
}

export function doorTransition(world: World, actor = world.queryFirst(ActorTrait)) {
    return actor != null && world.has(actor) ? actor.get(PilotInputTrait)?.door : undefined;
}

export function clearDoorTransition(world: World, actor: Entity) {
    const input = world.has(actor) && actor.get(PilotInputTrait);
    if (input) input.door = undefined;
}
