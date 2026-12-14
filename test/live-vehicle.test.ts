import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createRef } from "react";
import { act, create } from "@react-three/test-renderer";
import { HeightfieldCollider, RigidBody, type RapierRigidBody } from "@react-three/rapier";
import { disposeKhrBundle } from "@khr3/core";
import { PhysicsWorld } from "@khr3/core/react";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { Vehicle } from "../src/Vehicle.tsx";
import { compileKolmogorovCarBundle } from "../src/cars/index.ts";
import { computeBundleLowestTireY } from "../src/world.ts";

const DT = 1 / 120;
const TICKS = 360;
const GENE = 0x00a4d5ac;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

interface WheelTrace {
    readonly slot: number;
    readonly hitBody: number | null;
    readonly rayPosition: Vec3;
    readonly hitPosition: Vec3;
    readonly hitNormal: Vec3;
}

interface FrameTrace {
    readonly step: number;
    readonly position: Vec3;
    readonly quaternion: Quat;
    readonly linearVelocity: Vec3;
    readonly angularVelocity: Vec3;
    readonly contactCount: number;
    readonly terrainContactCount: number;
    readonly wheels: readonly WheelTrace[];
}

interface AirbornePhase {
    readonly start: number;
    readonly end: number;
    readonly length: number;
    readonly maxY: number;
}

function vec3(value: { readonly x: number; readonly y: number; readonly z: number }): Vec3 {
    return [value.x, value.y, value.z];
}

function quat(value: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly w: number;
}): Quat {
    return [value.x, value.y, value.z, value.w];
}

function terrainHeight(z: number): number {
    return z < 10 ? 0 : z < 20 ? (z - 10) * 0.25 : 2.5;
}

function sampledTerrainHeight(heights: Float32Array, x: number, z: number): number {
    const rows = 140;
    const columns = 4;
    const gx = Math.max(0, Math.min(columns, ((x + 10) / 20) * columns));
    const gz = Math.max(0, Math.min(rows, ((z + 10) / 70) * rows));
    const x0 = Math.min(columns - 1, Math.floor(gx));
    const z0 = Math.min(rows - 1, Math.floor(gz));
    const u = gx - x0;
    const v = gz - z0;
    const at = (column: number, row: number) => heights[column * (rows + 1) + row]!;
    const h00 = at(x0, z0);
    const h10 = at(x0 + 1, z0);
    const h01 = at(x0, z0 + 1);
    const h11 = at(x0 + 1, z0 + 1);
    return u + v <= 1
        ? h00 + (h10 - h00) * u + (h01 - h00) * v
        : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
}

function rotatedUp(q: Quat): Vec3 {
    const [x, y, z, w] = q;
    return [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
}

function assertFiniteFrame(frame: FrameTrace): void {
    const numbers = [
        ...frame.position,
        ...frame.quaternion,
        ...frame.linearVelocity,
        ...frame.angularVelocity,
        ...frame.wheels.flatMap((wheel) => [...wheel.rayPosition, ...wheel.hitPosition, ...wheel.hitNormal]),
    ];
    assert.ok(numbers.every(Number.isFinite), `non-finite live vehicle state at step ${frame.step}`);
}

function longestSustainedAirborne(trace: readonly FrameTrace[]): AirbornePhase | undefined {
    const phases: AirbornePhase[] = [];
    let start = -1;
    for (let i = 0; i <= trace.length; i++) {
        const airborne = i < trace.length && trace[i]!.contactCount === 0;
        if (airborne && start < 0) start = i;
        if (!airborne && start >= 0) {
            const frames = trace.slice(start, i);
            const length = i - start;
            if (length >= 20) {
                phases.push({
                    start: start + 1,
                    end: i,
                    length,
                    maxY: Math.max(...frames.map((frame) => frame.position[1])),
                });
            }
            start = -1;
        }
    }
    return phases.sort((a, b) => b.length - a.length)[0];
}

function sampleRapierHeightfield(
    heightFn: (x: number, z: number) => number,
    originX: number,
    originZ: number,
    sizeX: number,
    sizeZ: number,
    nrows: number,
    ncols = nrows,
): Float32Array {
    const strideZ = nrows + 1;
    const dst = new Float32Array(strideZ * (ncols + 1));
    for (let xCol = 0; xCol <= ncols; xCol++) {
        const x = originX + (xCol / ncols) * sizeX;
        const colBase = xCol * strideZ;
        for (let zRow = 0; zRow <= nrows; zRow++) {
            const z = originZ + (zRow / nrows) * sizeZ;
            dst[colBase + zRow] = heightFn(x, z);
        }
    }
    return dst;
}

async function runLiveReplay(label: string): Promise<readonly FrameTrace[]> {
    const bundle = compileKolmogorovCarBundle(GENE);
    const lowestTireY = computeBundleLowestTireY(bundle);
    const heights = sampleRapierHeightfield((_x, z) => terrainHeight(z), -10, -10, 20, 70, 140, 4);
    const vehicleRef = createRef<EcctrlVehicleHandle>();
    const terrainRef = createRef<RapierRigidBody>();
    const tree = React.createElement(PhysicsWorld, {
        gravity: [0, -9.81, 0],
        children: [
            React.createElement(
                RigidBody,
                {
                    key: "terrain",
                    ref: terrainRef,
                    type: "fixed",
                    colliders: false,
                    position: [0, 0, 25],
                },
                React.createElement(HeightfieldCollider, {
                    args: [140, 4, heights as unknown as number[], { x: 20, y: 1, z: 70 }],
                    friction: 0.9,
                }),
            ),
            React.createElement(Vehicle, {
                key: "vehicle",
                bundle,
                vehicleRef,
                position: [0, -lowestTireY + 0.03, 0],
                linearVelocity: [0, 0, 10],
                canSleep: false,
            }),
        ],
    });

    let renderer: Awaited<ReturnType<typeof create>> | undefined;
    try {
        await act(async () => {
            renderer = await create(tree);
        });
        assert.ok(renderer, `${label}: renderer did not mount`);

        const mountStarted = performance.now();
        let mountAttempts = 0;
        let mountReady = false;
        while (!mountReady && mountAttempts < 500 && performance.now() - mountStarted < 5000) {
            mountAttempts++;
            await act(async () => {
                await new Promise<void>((resolve) => setImmediate(resolve));
                await renderer!.update(tree);
                await Promise.resolve();
            });
            const handle = vehicleRef.current;
            mountReady = handle !== null && handle.wheelsInfo.size === 4 && terrainRef.current !== null;
        }
        assert.ok(
            mountReady,
            `${label}: live mount was not ready after ${mountAttempts} renderer updates in ` +
                `${(performance.now() - mountStarted).toFixed(1)}ms ` +
                `(handle=${vehicleRef.current !== null}, wheels=${vehicleRef.current?.wheelsInfo.size ?? 0}, ` +
                `terrain=${terrainRef.current !== null})`,
        );

        const vehicle = vehicleRef.current;
        const terrain = terrainRef.current;
        assert.ok(vehicle, `${label}: live EcctrlVehicleHandle was not exposed`);
        assert.ok(terrain, `${label}: live terrain body was not exposed`);
        assert.equal(vehicle.wheelsInfo.size, 4, `${label}: expected four production wheels`);
        const terrainHandle = terrain.handle;
        assert.ok(Number.isFinite(terrainHandle), `${label}: invalid terrain body handle`);

        const trace: FrameTrace[] = [];
        for (let step = 1; step <= TICKS; step++) {
            await act(async () => {
                vehicle.setMovement({ forward: true, brake: false });
                await renderer!.advanceFrames(1, DT);
            });

            const body = vehicle.body;
            const wheels = [...vehicle.wheelsInfo.values()].map((wheelRef, slot) => {
                const wheel = wheelRef.current;
                assert.ok(wheel, `${label}: missing live wheel info at step ${step}`);
                return {
                    slot,
                    hitBody: wheel.rayHitBody?.handle ?? null,
                    rayPosition: vec3(wheel.rayPos),
                    hitPosition: vec3(wheel.rayHitPos),
                    hitNormal: vec3(wheel.rayHitNormal),
                };
            });
            const frame: FrameTrace = {
                step,
                position: vec3(body.translation()),
                quaternion: quat(body.rotation()),
                linearVelocity: vec3(body.linvel()),
                angularVelocity: vec3(body.angvel()),
                contactCount: wheels.filter((wheel) => wheel.hitBody !== null).length,
                terrainContactCount: wheels.filter((wheel) => wheel.hitBody === terrainHandle).length,
                wheels,
            };
            assertFiniteFrame(frame);

            const [x, y, z] = frame.position;
            assert.ok(Math.abs(x) < 1.5, `${label}: left forward corridor at step ${step}: x=${x}`);
            assert.ok(z >= -0.25 && z < 45, `${label}: unexpected forward position at step ${step}: z=${z}`);
            assert.ok(
                y > sampledTerrainHeight(heights, x, z) - 0.1 && y < 6,
                `${label}: chassis tunneled terrain or escaped vertically at step ${step}: y=${y}, z=${z}`,
            );
            if (trace.length > 0) {
                const previous = trace[trace.length - 1]!;
                assert.ok(z >= previous.position[2] - 0.03, `${label}: reversed at step ${step}`);
                assert.ok(z - previous.position[2] < 0.5, `${label}: nonphysical forward jump at step ${step}`);
            }
            trace.push(frame);
        }

        const approach = trace.filter(
            (frame) =>
                frame.step >= 90 &&
                frame.step <= 150 &&
                frame.terrainContactCount === 4 &&
                frame.position[2] > 5 &&
                frame.position[2] < 11 &&
                frame.linearVelocity[2] > 8,
        );
        assert.ok(approach.length >= 10, `${label}: no sustained four-wheel grounded approach`);

        const airborne = longestSustainedAirborne(trace);
        assert.ok(
            airborne,
            `${label}: no sustained airborne phase; diagnostics=${JSON.stringify(
                [120, 180, 240, 250, 259, 270, 299, 300, 316, 360].map((step) => {
                    const frame = trace[step - 1]!;
                    return {
                        step,
                        position: frame.position,
                        velocity: frame.linearVelocity,
                        contacts: frame.contactCount,
                        terrainContacts: frame.terrainContactCount,
                    };
                }),
            )}`,
        );
        assert.ok(
            airborne.start >= 220 && airborne.start <= 285,
            `${label}: launch left expected step range: ${airborne.start}`,
        );
        assert.ok(
            airborne.end >= 275 && airborne.end <= 340,
            `${label}: airborne phase ended outside expected range: ${airborne.end}`,
        );
        const launch = trace[airborne.start - 1]!;
        assert.ok(launch.linearVelocity[1] > 1, `${label}: launch vy did not rise: ${launch.linearVelocity[1]}`);
        assert.ok(launch.linearVelocity[2] > 12, `${label}: launch vz did not rise: ${launch.linearVelocity[2]}`);
        assert.ok(airborne.maxY > 3 && airborne.maxY < 5, `${label}: implausible airborne apex ${airborne.maxY}`);

        const firstLanding = trace[airborne.end];
        assert.ok(firstLanding, `${label}: trace ended before landing`);
        assert.equal(firstLanding.step, airborne.end + 1);
        assert.ok(firstLanding.contactCount > 0, `${label}: first landing has no collision contact`);
        assert.ok(firstLanding.linearVelocity[1] < 0, `${label}: first landing was not falling`);

        const fourWheelLanding = trace.find(
            (frame) =>
                frame.step > firstLanding.step &&
                frame.step <= firstLanding.step + 40 &&
                frame.terrainContactCount === 4,
        );
        assert.ok(fourWheelLanding, `${label}: no four-wheel landing followed first contact`);

        const final = trace[trace.length - 1]!;
        const up = rotatedUp(final.quaternion);
        assert.ok(up[1] > 0.9, `${label}: final chassis is not upright: up=${up}`);
        assert.ok(final.position[2] > 25 && final.position[2] < 40, `${label}: insufficient final forward progress`);
        assert.ok(final.linearVelocity[2] > 5, `${label}: vehicle did not continue forward after landing`);
        assert.equal(final.terrainContactCount, 4, `${label}: final wheels are not on the terrain`);

        console.log(
            `${label}: approach steps ${approach[0]!.step}-${approach[approach.length - 1]!.step}; ` +
                `airborne ${airborne.start}-${airborne.end} (${airborne.length} ticks, maxY ${airborne.maxY.toFixed(5)}); ` +
                `launch vy ${launch.linearVelocity[1].toFixed(5)}, vz ${launch.linearVelocity[2].toFixed(5)}; ` +
                `first landing ${firstLanding.step} (${firstLanding.contactCount} contacts, vy ${firstLanding.linearVelocity[1].toFixed(5)}); ` +
                `four-wheel landing ${fourWheelLanding.step}; final z ${final.position[2].toFixed(5)}`,
        );
        return trace;
    } finally {
        if (renderer) {
            await act(async () => {
                await renderer!.unmount();
            });
        }
        disposeKhrBundle(bundle);
    }
}

test("live R3F/Rapier vehicle launches, lands, and replays deterministically at fixed dt", async () => {
    const first = await runLiveReplay("run A");
    const second = await runLiveReplay("run B");
    assert.equal(first.length, TICKS);
    assert.equal(second.length, TICKS);
    assert.deepEqual(second, first, "fresh fixed-dt live runs produced different complete traces");
});
