import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

test("mobile UX gate 1: every HTML entrypoint enforces iOS/iPadOS viewport-fit=cover, 100dvh, overscroll-behavior:none, and zero external Google Fonts links", () => {
    const htmlFiles = [
        "index.html",
        "wheel-lab.html",
        "templates/road/index.html",
        "templates/dust/index.html",
        "templates/longline/index.html",
        "templates/demolition/index.html",
        "templates/tugline/index.html",
    ];

    for (const rel of htmlFiles) {
        const html = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
        assert.match(html, /viewport-fit=cover/, `${rel}: missing viewport-fit=cover`);
        assert.match(html, /user-scalable=no/, `${rel}: missing user-scalable=no`);
        assert.match(html, /100dvh/, `${rel}: missing 100dvh mobile viewport height`);
        assert.match(html, /overscroll-behavior:\s*none/, `${rel}: missing overscroll-behavior: none`);
        assert.equal(
            /fonts\.googleapis\.com|fonts\.gstatic\.com/.test(html),
            false,
            `${rel}: must use native system font stacks without external Google Fonts requests`,
        );
    }
});

test("mobile UX gate 2: FpsArena enables touchControls, Tugline disables foot touchControls overlap, and KolmoModeHeader publishes --kolmo-header-offset", () => {
    const fpsSrc = fs.readFileSync(path.join(REPO_ROOT, "site/src/FpsArena.tsx"), "utf8");
    assert.match(fpsSrc, /touchControls="auto"/, "FpsArena must enable touchControls='auto' for iPhone/iPad");
    assert.match(fpsSrc, /--kolmo-header-offset/, "FpsArena HUD badge must respect --kolmo-header-offset");
    assert.equal(fpsSrc.includes("bottom: 24"), false, "FpsArena HUD must not overlap bottom-left thumb Joystick");

    const tugSrc = fs.readFileSync(path.join(REPO_ROOT, "templates/tugline/src/App.tsx"), "utf8");
    assert.match(
        tugSrc,
        /touchControls=\{false\}/,
        "Tugline must pass touchControls={false} so engine foot controls do not overlap helm touch buttons",
    );

    const tugHudSrc = fs.readFileSync(path.join(REPO_ROOT, "templates/tugline/src/components/Hud.tsx"), "utf8");
    assert.match(tugHudSrc, /maxTouchPoints\s*>\s*0/, "Tugline HUD must detect iPadOS touch via navigator.maxTouchPoints");

    const headerSrc = fs.readFileSync(path.join(REPO_ROOT, "site/src/KolmoModeHeader.tsx"), "utf8");
    assert.match(
        headerSrc,
        /--kolmo-header-offset/,
        "KolmoModeHeader must set --kolmo-header-offset on documentElement while mounted",
    );
});

test("mobile UX gate 3: Toolgun wires kolmo:toggle-studio, kolmo:toolgun-rotate, and mobile Fire button store, and ToolgunStudio inputs prevent iOS zoom", () => {
    const toolgunSrc = fs.readFileSync(path.join(REPO_ROOT, "src/Toolgun.tsx"), "utf8");
    assert.match(toolgunSrc, /kolmo:toggle-studio/, "Toolgun must handle kolmo:toggle-studio from mobile Studio pill");
    assert.match(toolgunSrc, /kolmo:toolgun-rotate/, "Toolgun must handle kolmo:toolgun-rotate from mobile +30° pill");
    assert.match(toolgunSrc, /useButtonStore\.subscribe/, "Toolgun must subscribe to useButtonStore to fire on mobile touch");

    const studioSrc = fs.readFileSync(path.join(REPO_ROOT, "src/ToolgunStudio.tsx"), "utf8");
    assert.match(
        studioSrc,
        /S_INPUT[\s\S]*?fontSize:\s*16\b/,
        "ToolgunStudio text inputs must use fontSize >= 16px to prevent iOS Safari forced viewport zoom",
    );

    const touchSrc = fs.readFileSync(path.join(REPO_ROOT, "src/TouchControls.tsx"), "utf8");
    assert.match(touchSrc, /onDragDelta/, "TouchControls Fire button must wire onDragDelta for thumb-aim while firing");
    assert.match(touchSrc, /--kolmo-header-offset/, "TouchControls top pills must offset below --kolmo-header-offset");
});

test("mobile UX gate 4: geological boulder shaping produces oblate seated facets with zero duplicate hull extractors and Rapier collider density", () => {
    const boulder = buildSuikaPolyhedronData(
        { tier: 0, label: "Boulder", radiusM: 1.0, massKg: 1450, color: "#a8a29e", detail: 2, irregularity: 0.22 },
        42,
    );
    assert.ok(boulder.hullVertices.length >= 36, "expected >= 12 convex hull vertices");
    boulder.geometry.computeBoundingBox();
    const box = boulder.geometry.boundingBox!;
    const size = new THREE.Vector3();
    box.getSize(size);
    assert.ok(size.y < Math.max(size.x, size.z), `expected oblate geological boulder seating (size.y=${size.y.toFixed(3)} < horiz=${Math.max(size.x, size.z).toFixed(3)})`);

    const extracted = extractConvexHullVertices(boulder.geometry);
    assert.equal(extracted.length % 3, 0);
    assert.ok(extracted.length >= 36);
    boulder.geometry.dispose();

    const junkSrc = fs.readFileSync(path.join(REPO_ROOT, "src/BreakableJunk.tsx"), "utf8");
    assert.equal(junkSrc.includes("function extractHullVertices"), false, "BreakableJunk must reuse shared extractConvexHullVertices");
    assert.match(junkSrc, /density:\s*defaultDensity/, "BreakableJunk must assign physical Rapier collider density by default");
});

test("mobile UX gate 5: buildFootMovementInput honors joystick sprint-lock and TouchControls renders SVG glyphs cleanly without dead interact buttons", () => {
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

    // Live @pinkaphant/ecctrl/input useJoystickStore regression: joysticks.default is pre-populated with
    // { active: false, x: 0, y: 0, locked: false }, while <Joystick id="left" /> writes to joysticks.left.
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
        React.createElement(WorldProvider, { world }, React.createElement(TouchControls, { mode: true })),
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
        React.createElement(WorldProvider, { world }, React.createElement(TouchControls, { mode: true })),
    );
    assert.ok(
        nearCarHtml.includes('aria-label="Enter vehicle"'),
        "walking near a parked car must surface the contextual Enter vehicle button",
    );
});

test("mobile UX gate 6: launcher CTA grid fits portrait screens and opens Studio/Gate deterministically without setTimeout", () => {
    const cssSrc = fs.readFileSync(path.join(REPO_ROOT, "site/src/launcher.css"), "utf8");
    const overlaySrc = fs.readFileSync(path.join(REPO_ROOT, "site/src/KolmoTitleOverlay.tsx"), "utf8");
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "site/src/main.tsx"), "utf8");
    const toolgunSrc = fs.readFileSync(path.join(REPO_ROOT, "src/Toolgun.tsx"), "utf8");

    assert.match(cssSrc, /\.kolmo-cta-row\s*\{[\s\S]*?display:\s*grid;/, ".kolmo-cta-row must use CSS Grid so 3 CTAs never clip on 375px portrait phones");
    assert.equal(overlaySrc.includes("setTimeout"), false, "KolmoTitleOverlay must not use fragile setTimeout races to open Studio or Asset Gate");
    assert.match(mainSrc, /__kolmoPendingStudioTab/, "site/src/main.tsx must queue pending Studio/Gate tabs across Suspense and mode switches");
    assert.match(toolgunSrc, /__kolmoPendingStudioTab/, "Toolgun must consume queued pending Studio/Gate tab deterministically on mount");
});
