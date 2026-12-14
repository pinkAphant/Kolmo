import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as THREE from "three";
import { createWorld } from "koota";
import { useJoystickStore } from "@pinkaphant/ecctrl/input";
import {
    WorldProvider,
    WorldSessionTrait,
    buildCarVehicleInput,
    buildFootMovementInput,
    resolveLeftJoystick,
    type KolmoDriverKeys,
} from "../src/ecs/index.ts";
import { TouchControls } from "../src/TouchControls.tsx";
import { buildSuikaPolyhedronData, extractConvexHullVertices } from "../src/Suika.tsx";

test("geological boulder shaping produces oblate seated convex hulls", () => {
    const boulder = buildSuikaPolyhedronData(
        { tier: 0, label: "Boulder", radiusM: 1.0, massKg: 1450, color: "#a8a29e", detail: 2, irregularity: 0.22 },
        42,
    );
    assert.ok(boulder.hullVertices.length >= 36, "expected >= 12 convex hull vertices");
    boulder.geometry.computeBoundingBox();
    const box = boulder.geometry.boundingBox!;
    const size = new THREE.Vector3();
    box.getSize(size);
    assert.ok(
        size.y < Math.max(size.x, size.z),
        `expected oblate geological boulder seating (size.y=${size.y.toFixed(3)} < horiz=${Math.max(size.x, size.z).toFixed(3)})`,
    );

    const extracted = extractConvexHullVertices(boulder.geometry);
    assert.equal(extracted.length % 3, 0);
    assert.ok(extracted.length >= 36);
    boulder.geometry.dispose();
});

test("buildFootMovementInput and resolveLeftJoystick map ecctrl left stick to foot sprint and vehicle steering", () => {
    const idleKeys: KolmoDriverKeys = {
        forward: false,
        backward: false,
        leftward: false,
        rightward: false,
        jump: false,
        run: false,
        brake: false,
        interact: false,
        flip: false,
        toggleView: false,
        toggleLights: false,
        yawLeft: false,
        yawRight: false,
        descend: false,
    };

    const walking = buildFootMovementInput({ keys: idleKeys, joyL: { x: 0, y: 0.7, locked: false } });
    assert.equal(walking.run, false);
    const sprintLocked = buildFootMovementInput({ keys: idleKeys, joyL: { x: 0, y: 1.0, locked: true } });
    assert.equal(sprintLocked.run, true, "upward floating-joystick sprint-lock must latch run=true");

    useJoystickStore.getState().resetJoystick("default");
    useJoystickStore.getState().setJoystick(0.64, 0.88, "left", true);
    try {
        const resolved = resolveLeftJoystick(useJoystickStore.getState().joysticks);
        assert.ok(resolved, "resolveLeftJoystick must return active joysticks.left over idle joysticks.default");
        assert.equal(resolved?.x, 0.64);
        assert.equal(resolved?.y, 0.88);
        assert.equal(resolved?.locked, true);

        const footFromStore = buildFootMovementInput({ keys: idleKeys, joyL: resolved });
        assert.equal(footFromStore.joystick?.x, 0.64);
        assert.equal(footFromStore.joystick?.y, 0.88);
        assert.equal(footFromStore.run, true);

        const carFromStore = buildCarVehicleInput({ keys: idleKeys, joyL: resolved });
        assert.equal(carFromStore.joystickL?.x, 0.64);
    } finally {
        useJoystickStore.getState().resetJoystick("left");
    }

    const world = createWorld(WorldSessionTrait);
    const footHtml = renderToStaticMarkup(
        React.createElement(WorldProvider, {
            world,
            children: React.createElement(TouchControls, { mode: true }),
        }),
    );
    assert.ok(footHtml.includes("<svg"), "rendered TouchControls DOM must contain vector SVG glyphs");
    assert.equal(
        footHtml.includes('aria-label="Interact"'),
        false,
        "on-foot TouchControls must omit dead Interact button when no vehicle or jointed prop is nearby",
    );

    world.set(WorldSessionTrait, {
        ...world.get(WorldSessionTrait)!,
        nearVehicleLabel: "Group B Rally",
    });
    const nearCarHtml = renderToStaticMarkup(
        React.createElement(WorldProvider, {
            world,
            children: React.createElement(TouchControls, { mode: true }),
        }),
    );
    assert.ok(
        nearCarHtml.includes('aria-label="Enter vehicle"'),
        "walking near a parked car must surface the contextual Enter vehicle button",
    );

    world.set(WorldSessionTrait, {
        ...world.get(WorldSessionTrait)!,
        mode: "car",
        nearVehicleLabel: "",
    });
    const carHtml = renderToStaticMarkup(
        React.createElement(WorldProvider, {
            world,
            children: React.createElement(TouchControls, { mode: true }),
        }),
    );
    assert.ok(carHtml.includes('aria-label="Accelerator"'), "car mode must render Accelerator pedal");
    assert.ok(carHtml.includes('aria-label="Exit vehicle"'), "car mode must render Exit vehicle control");

    world.set(WorldSessionTrait, {
        ...world.get(WorldSessionTrait)!,
        mode: "flight",
    });
    const flightHtml = renderToStaticMarkup(
        React.createElement(WorldProvider, {
            world,
            children: React.createElement(TouchControls, { mode: true, disabledKeys: { toggleView: true } }),
        }),
    );
    assert.ok(flightHtml.includes('aria-label="Exit aircraft"'), "flight mode must render Exit aircraft control");
    assert.equal(
        flightHtml.includes('aria-label="Toggle camera perspective"'),
        false,
        "disabledKeys.toggleView must suppress the camera toggle touch button",
    );
    world.destroy();
});
