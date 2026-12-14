import RAPIER from "@dimforge/rapier3d-compat";
import { BuoyancyController, createFlatSurface, type WaterSurface } from "@pinkaphant/kolmo/water";
import { driveBoat, wetGrip, type DriveInput } from "./boat-control.js";
import { BOAT, CRATE, FIXED_DT, GRAVITY, LINE } from "./constants.js";
import type { Sea } from "./sea.js";
import { Simulation, type Fleet } from "./simulation.js";
import type { Game } from "./store.js";

// A round's world made straight on Rapier, with the numbers of constants.ts and the same hooks' controllers the scene
// uses, so the tests can run minutes of play in a blink with no React and no renderer. The scene test checks that the
// real components make the same world.

let ready: Promise<void> | null = null;

export function initRapier(): Promise<void> {
    return (ready ??= RAPIER.init());
}

const NO_CONTACT = 0;

export interface TestWorld {
    world: RAPIER.World;
    boat: RAPIER.RigidBody;
    floats: RAPIER.RigidBody[];
    crates: RAPIER.RigidBody[];
    fleet: Fleet;
    /** Water time at the start of the next step. */
    readonly time: number;
    /** One physics step: the helm if a simulation was given, the buoyancy of every body, the world, then the rules. */
    step(input?: DriveInput): void;
    /** `seconds` of steps with the same input. */
    run(seconds: number, input?: DriveInput): void;
    boatController: BuoyancyController;
}

export interface TestWorldOptions {
    /** Still water when absent. */
    sea?: Sea;
    simulation?: Simulation;
    game?: Game;
    withLine?: boolean;
    withCrates?: boolean;
}

export function createTestWorld(options: TestWorldOptions = {}): TestWorld {
    const surface: WaterSurface = options.sea?.surface ?? createFlatSurface();
    const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = FIXED_DT;
    let time = 0;
    const clock = () => time;

    const boat = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCanSleep(false));
    world.createCollider(RAPIER.ColliderDesc.cuboid(...BOAT.halfExtents).setDensity(BOAT.density).setCollisionGroups(NO_CONTACT), boat);
    const boatController = new BuoyancyController({ surface, time: clock, timeStep: FIXED_DT, cells: { slices: BOAT.slices }, drag: BOAT.drag });
    const controllers: Array<[BuoyancyController, RAPIER.RigidBody]> = [[boatController, boat]];

    const floats: RAPIER.RigidBody[] = [];
    if (options.withLine ?? true) {
        let prev = boat;
        let anchor: { x: number; y: number; z: number } = { x: BOAT.tow[0], y: BOAT.tow[1], z: BOAT.tow[2] };
        for (let i = 0; i < LINE.floats; i++) {
            const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCanSleep(false).setTranslation(0, 0, BOAT.tow[2] + (i + 1) * LINE.spacing));
            world.createCollider(RAPIER.ColliderDesc.ball(LINE.floatRadius).setDensity(LINE.floatDensity).setCollisionGroups(NO_CONTACT), body);
            world.createImpulseJoint(RAPIER.JointData.rope(LINE.spacing, anchor, { x: 0, y: 0, z: 0 }), prev, body, true);
            controllers.push([new BuoyancyController({ surface, time: clock, timeStep: FIXED_DT }), body]);
            floats.push(body);
            prev = body;
            anchor = { x: 0, y: 0, z: 0 };
        }
    }

    const crates: RAPIER.RigidBody[] = [];
    if (options.withCrates ?? false) {
        const [hx, hy, hz] = CRATE.halfExtents;
        for (let i = 0; i < CRATE.count; i++) {
            const start = options.simulation?.initialCrates[i] ?? { x: 20 + 8 * i, z: 30 };
            const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCanSleep(false).setTranslation(start.x, 0, start.z));
            world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setDensity(CRATE.density).setCollisionGroups(NO_CONTACT), body);
            controllers.push([new BuoyancyController({ surface, time: clock, timeStep: FIXED_DT }), body]);
            crates.push(body);
        }
    }

    const fleet: Fleet = { boat, floats, crates };
    const idle: DriveInput = { throttle: 0, steer: 0 };

    const step = (input: DriveInput = idle): void => {
        if (options.simulation !== undefined) {
            options.simulation.beforeStep(fleet, input, boatController.stats.submergedFraction, FIXED_DT);
        } else {
            driveBoat(boat, input, wetGrip(boatController.stats.submergedFraction), FIXED_DT);
        }
        for (const [controller, body] of controllers) controller.beforeStep(world, body);
        world.step();
        for (const [controller, body] of controllers) controller.afterStep(world, body);
        time += FIXED_DT;
        options.simulation?.afterStep(fleet, time, FIXED_DT);
    };

    return {
        world,
        boat,
        floats,
        crates,
        fleet,
        get time() {
            return time;
        },
        step,
        run(seconds, input) {
            const n = Math.round(seconds / FIXED_DT);
            for (let i = 0; i < n; i++) step(input);
        },
        boatController,
    };
}

/** Speed of a body on the water plane. */
export function planarSpeed(body: RAPIER.RigidBody): number {
    const v = body.linvel();
    return Math.hypot(v.x, v.z);
}

/** The tilt of a body's up axis from the vertical, radians. */
export function tilt(body: RAPIER.RigidBody): number {
    const q = body.rotation();
    return Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (q.x * q.x + q.z * q.z))));
}
