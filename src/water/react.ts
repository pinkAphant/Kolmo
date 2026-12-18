/**
 * @pinkaphant/kolmo/water/react: stateless `useFrame`-native buoyancy and ocean clock hooks
 * aligned with `@pinkaphant/ecctrl` (`TimeControl`) and `@khr3/core` (`PhysicsWorld`).
 *
 * Frame order inside `<PhysicsWorld>`:
 * 1. `<TimestepPresync>` publishes `world.timestep` in `useFrame`.
 * 2. Scene children (`Ecctrl`, `EcctrlVehicle`, `useBuoyancy`, `usePhysicsClock`) run in `useFrame`.
 *    `useBuoyancy` releases the previous step's held fluid wrench first, solves and holds the new
 *    fluid force/torque for `world.timestep`, and feeds hull + per-propeller immersion
 *    (`nozzleSubmergedByName`) to `EcctrlVehicle.setWaterState`.
 * 3. `<TimeControl>` steps Rapier (`step(dt)`) at the end of the frame.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useAfterPhysicsStep, useRapier, type RapierRigidBody } from "@react-three/rapier";
import { useCustomGravity } from "@pinkaphant/ecctrl/gravity";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { isLiveRapierBody } from "../ecs/liveBody.ts";
import { BuoyancyController, type BuoyancyControllerOptions } from "./controller.ts";
import { WaterSurfaceSample } from "./surface.ts";
import type { GravityFn } from "./solver.ts";

/** The physics clock: water time as the sum of the `world.timestep` intervals taken. */
export interface PhysicsClock {
    time: number;
}

/**
 * Advances `clock.time` by `world.timestep` each frame inside `<PhysicsWorld>`, pausing automatically
 * when `world.timestep <= 0` (`TimeControl` paused or `timeScale === 0`).
 */
export function usePhysicsClock(start = 0): PhysicsClock {
    const { world } = useRapier();
    const ref = useRef<PhysicsClock | null>(null);
    ref.current ??= { time: start };
    const clock = ref.current;
    useFrame(() => {
        if (world.timestep > 0) {
            clock.time += world.timestep;
        }
    }, -1);
    return clock;
}

export interface UseBuoyancyOptions extends Omit<BuoyancyControllerOptions, "time" | "gravity"> {
    /** Water time: a clock from `usePhysicsClock`, or a function that returns seconds. */
    clock: { readonly time: number } | (() => number);
    /**
     * `"world"` (default): the physics world's own gravity. `"custom"`: `ecctrl`'s `useCustomGravity` field.
     */
    gravity?: "world" | "custom" | GravityFn;
    /** Enable or disable buoyancy evaluation (`default: true`). */
    enabled?: boolean;
    /** Optional `EcctrlVehicleHandle` ref/getter to receive hull + per-propeller `setWaterState` immersion. */
    vehicle?: RefObject<EcctrlVehicleHandle | null> | (() => EcctrlVehicleHandle | null);
}

const _probe = new THREE.Vector3();
const _propWorldPos = new THREE.Vector3();
const _vehQuat = new THREE.Quaternion();
const _surfaceSample = new WaterSurfaceSample();

interface MutableWaterState {
    submergedFraction: number;
    nozzleSubmerged: number;
    nozzleSubmergedByName?: Record<string, number>;
}

const customGravity: GravityFn = (x, y, z, out) => {
    const g = useCustomGravity.getState().gravityField(_probe.set(x, y, z));
    out.x = g.x;
    out.y = g.y;
    out.z = g.z;
};

function toControllerOptions(options: UseBuoyancyOptions): BuoyancyControllerOptions {
    const { clock, gravity, enabled: _enabled, vehicle: _vehicle, ...rest } = options;
    return {
        ...rest,
        time: typeof clock === "function" ? clock : () => clock.time,
        gravity: gravity === "custom" ? customGravity : gravity,
    };
}

function syncVehicleWaterState(
    vh: EcctrlVehicleHandle,
    body: RapierRigidBody,
    submergedFraction: number,
    surface: BuoyancyControllerOptions["surface"],
    waterTime: number,
    nozzleMap: Record<string, number>,
    waterState: MutableWaterState,
): void {
    if (typeof vh.setWaterState !== "function") return;
    if (vh.propellersInfo.size === 0) {
        waterState.submergedFraction = submergedFraction;
        waterState.nozzleSubmerged = submergedFraction;
        waterState.nozzleSubmergedByName = undefined;
        vh.setWaterState(waterState);
        return;
    }

    const t = body.translation();
    const r = body.rotation();
    _vehQuat.set(r.x, r.y, r.z, r.w).normalize();

    let sumImmersion = 0;
    let count = 0;
    for (const [mapKey, propRef] of vh.propellersInfo.entries()) {
        const p = propRef.current;
        if (!p) continue;
        if (p.worldThrustPos && p.worldThrustPos.lengthSq() > 1e-12) {
            _propWorldPos.copy(p.worldThrustPos);
        } else {
            _propWorldPos.copy(p.thrustPos).applyQuaternion(_vehQuat);
            _propWorldPos.x += t.x;
            _propWorldPos.y += t.y;
            _propWorldPos.z += t.z;
        }
        let diskImmersion = submergedFraction;
        if (surface.sample(_propWorldPos.x, _propWorldPos.y, _propWorldPos.z, waterTime, _surfaceSample)) {
            const distAbove =
                _surfaceSample.nx * _propWorldPos.x +
                _surfaceSample.ny * _propWorldPos.y +
                _surfaceSample.nz * _propWorldPos.z -
                _surfaceSample.offset;
            const diskRadius = 0.25;
            diskImmersion = Math.max(0, Math.min(1, 0.5 - distAbove / (2 * diskRadius)));
        }
        const key = p.name || p.id || mapKey;
        nozzleMap[key] = diskImmersion;
        if (p.id && p.id !== key) nozzleMap[p.id] = diskImmersion;
        sumImmersion += diskImmersion;
        count += 1;
    }

    waterState.submergedFraction = submergedFraction;
    waterState.nozzleSubmerged = count > 0 ? sumImmersion / count : submergedFraction;
    waterState.nozzleSubmergedByName = nozzleMap;
    vh.setWaterState(waterState);
}

/**
 * Floats a dynamic Rapier body in `useFrame` (`world.timestep`), matching `ecctrl` (`TimeControl`).
 */
export function useBuoyancy(
    bodyOrGetter: RefObject<RapierRigidBody | null> | (() => RapierRigidBody | null),
    options: UseBuoyancyOptions,
): BuoyancyController {
    const { world } = useRapier();
    const enabled = options.enabled ?? true;
    const config = useMemo(
        () => toControllerOptions(options),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [
            options.surface,
            options.clock,
            options.gravity,
            options.timeStep,
            options.fluidDensity,
            options.drag?.linear,
            options.drag?.quadratic,
            options.drag?.angular,
            options.slamming,
            options.addedMass,
            options.buoyancyDirection,
            options.implicit,
            options.cells?.sides,
            options.cells?.capRings,
            options.cells?.slices,
        ],
    );
    const ref = useRef<BuoyancyController | null>(null);
    const controller = (ref.current ??= new BuoyancyController(config));
    const heldBodyRef = useRef<RapierRigidBody | null>(null);
    const nozzleMapRef = useRef<Record<string, number>>({});
    const nozzleVehicleRef = useRef<EcctrlVehicleHandle | null>(null);
    const nozzlePropCountRef = useRef(-1);
    const waterStateRef = useRef<MutableWaterState>({
        submergedFraction: 0,
        nozzleSubmerged: 0,
        nozzleSubmergedByName: undefined,
    });

    useLayoutEffect(() => {
        controller.configure(config);
    }, [controller, config]);

    useAfterPhysicsStep((steppedWorld) => {
        const prevBody = heldBodyRef.current;
        if (!prevBody) return;
        heldBodyRef.current = null;
        if (isLiveRapierBody(steppedWorld, prevBody)) {
            controller.afterStep(steppedWorld, prevBody);
        }
    });

    useEffect(() => {
        return () => {
            const prev = heldBodyRef.current;
            heldBodyRef.current = null;
            if (prev && isLiveRapierBody(world, prev)) {
                controller.solver?.release(prev);
            }
        };
    }, [world, controller]);

    useFrame(() => {
        const prevBody = heldBodyRef.current;
        if (prevBody) {
            heldBodyRef.current = null;
            if (isLiveRapierBody(world, prevBody)) {
                controller.solver?.release(prevBody);
            }
        }

        if (!enabled || !(world.timestep > 0)) return;
        const body = typeof bodyOrGetter === "function" ? bodyOrGetter() : bodyOrGetter.current;
        if (!body || !isLiveRapierBody(world, body) || !body.isDynamic()) return;

        controller.beforeStep(world, body);
        heldBodyRef.current = body;

        const vh =
            typeof options.vehicle === "function"
                ? options.vehicle()
                : options.vehicle?.current ?? null;
        if (vh) {
            if (nozzleVehicleRef.current !== vh || nozzlePropCountRef.current !== vh.propellersInfo.size) {
                nozzleMapRef.current = {};
                nozzleVehicleRef.current = vh;
                nozzlePropCountRef.current = vh.propellersInfo.size;
            }
            const tNow = typeof options.clock === "function" ? options.clock() : options.clock.time;
            syncVehicleWaterState(
                vh,
                body,
                controller.stats.submergedFraction,
                options.surface,
                tNow,
                nozzleMapRef.current,
                waterStateRef.current,
            );
        }
    });

    return controller;
}
