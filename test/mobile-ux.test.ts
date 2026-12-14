import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as THREE from "three";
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
