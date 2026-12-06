/**
 * @pinkaphant/kolmo/water/react: stateless hooks that float a Rapier body. They wrap no component and set no React
 * state: the work happens in react-three-rapier's before/after physics-step callbacks.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import * as THREE from "three";
import { useAfterPhysicsStep, useBeforePhysicsStep, type RapierRigidBody } from "@react-three/rapier";
import { useCustomGravity } from "@pinkaphant/ecctrl/gravity";
import { BuoyancyController, type BuoyancyControllerOptions } from "./water/controller.js";
import type { GravityFn } from "./water/solver.js";

/** The physics clock: water time as the sum of the steps the world has taken. */
export interface PhysicsClock {
    time: number;
}

/**
 * One clock for the water: it advances by `world.timestep` after every physics step, so it stops when the world is
 * paused and follows ecctrl's `TimeControl` pause and time scale. Make one where the ocean lives, pass it to every `useBuoyancy` and read the same
 * `clock.time` for the shader's wave uniforms, so the hulls and the visible waves never drift apart. Between two
 * steps `time` is the time of the next step's start.
 */
export function usePhysicsClock(start = 0): PhysicsClock {
    const ref = useRef<PhysicsClock | null>(null);
    ref.current ??= { time: start };
    const clock = ref.current;
    useAfterPhysicsStep((world) => {
        clock.time += world.timestep;
    });
    return clock;
}

export interface UseBuoyancyOptions extends Omit<BuoyancyControllerOptions, "time" | "gravity"> {
    /** Water time: a clock from `usePhysicsClock`, or a function that returns seconds. */
    clock: { readonly time: number } | (() => number);
    /**
     * "world" (the default): the physics world's own gravity. "custom": the field of ecctrl's `useCustomGravity`,
     * read from the store every step. Or any gravity function. With "custom" or a function the weight is applied by
     * the hook, so the world's gravity must be zero (`<Physics gravity={[0, 0, 0]}>`) and `applyGravityField` must
     * not be called for this body.
     */
    gravity?: "world" | "custom" | GravityFn;
}

const probe = new THREE.Vector3();

/** ecctrl's gravity field as a gravity function. The store is read on every call, so `setGravityField` takes effect at once. */
const customGravity: GravityFn = (x, y, z, out) => {
    const g = useCustomGravity.getState().gravityField(probe.set(x, y, z));
    out.x = g.x;
    out.y = g.y;
    out.z = g.z;
};

function toControllerOptions(options: UseBuoyancyOptions): BuoyancyControllerOptions {
    const { clock, gravity, ...rest } = options;
    return {
        ...rest,
        time: typeof clock === "function" ? clock : () => clock.time,
        gravity: gravity === "custom" ? customGravity : gravity,
    };
}

/**
 * Floats a dynamic body: each physics step it adds the buoyancy, drag and added-mass force of the water under the
 * body's colliders before the world steps, and takes it back after. Balls, cuboids, capsules, cylinders and convex
 * hulls are displaced exactly; any other collider throws.
 *
 * The returned controller is stable across renders. Read `controller.stats` (submerged volume, waterplane area,
 * centre of buoyancy, relative speed) from `useFrame` for splashes and sound; it is never React state. While any part
 * of the body is in the water the force is applied with a wake-up, so a floating body never sleeps (with a gravity
 * function the weight is applied the same way when dry too). Call `controller.rebuild()` after changing a collider's
 * shape or density.
 *
 * Under stock `@react-three/rapier` `<Physics>`, give `<Physics>` a fixed `timeStep` and pass the same number as
 * `timeStep` here (`<Physics>` writes `world.timestep` after `beforeStep`). Under `@khr3/core`'s `<PhysicsWorld>`,
 * omit `timeStep`: `<PhysicsWorld>` publishes `world.timestep` before stepping, so `beforeStep` and `afterStep` share
 * the exact interval automatically.
 */
export function useBuoyancy(bodyRef: RefObject<RapierRigidBody | null>, options: UseBuoyancyOptions): BuoyancyController {
    const config = toControllerOptions(options);
    const ref = useRef<BuoyancyController | null>(null);
    const controller = (ref.current ??= new BuoyancyController(config));
    useLayoutEffect(() => {
        controller.configure(config);
    });
    useBeforePhysicsStep((world) => {
        const body = bodyRef.current;
        if (body !== null) controller.beforeStep(world, body);
    });
    useAfterPhysicsStep((world) => {
        const body = bodyRef.current;
        if (body !== null) controller.afterStep(world, body);
    });
    return controller;
}
