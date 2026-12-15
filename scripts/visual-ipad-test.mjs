#!/usr/bin/env node
/**
 * Visual QA harness for Kolmo across iPad Landscape (1024x768), iPad Portrait (768x1024),
 * iPhone Portrait (390x844), and iPhone Landscape (844x390).
 *
 * Drives a car, verifies zero overlap across header, radar, template HUD strip, and touch controls,
 * exits the car and checks on-foot controls, and asserts zero page & console errors.
 *
 * Usage:
 *   npm run site:preview -- --host 127.0.0.1 --port 4173
 *   npm run test:visual
 *   TARGET_URL=http://127.0.0.1:4173/?touch=1 HEADLESS=1 npm run test:visual
 *   PLAYWRIGHT_CHANNEL=chrome npm run test:visual
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const TARGET_URL = process.env.TARGET_URL || "http://127.0.0.1:4173/?touch=1";
const HEADLESS = process.env.HEADLESS === "1";
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || "";
const PLAYWRIGHT_CHANNEL = process.env.PLAYWRIGHT_CHANNEL || "";

if (SCREENSHOT_DIR) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

const VIEWPORTS = [
    { slug: "ipad-landscape", name: "iPad Landscape", width: 1024, height: 768 },
    { slug: "ipad-portrait", name: "iPad Portrait", width: 768, height: 1024 },
    { slug: "iphone-portrait", name: "iPhone Portrait", width: 390, height: 844 },
    { slug: "iphone-landscape", name: "iPhone Landscape", width: 844, height: 390 },
];

function rectsOverlap(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function assertInsideViewport(box, vp, label) {
    assert.ok(box, `${vp.name}: ${label} has no bounding box`);
    assert.ok(
        box.x >= -1 && box.y >= -1 && box.x + box.width <= vp.width + 2 && box.y + box.height <= vp.height + 2,
        `${vp.name}: ${label} clipped outside viewport (${JSON.stringify(box)})`,
    );
}

function assertNoPairwiseOverlap(entries, vp) {
    for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
            const a = entries[i];
            const b = entries[j];
            if (!a.box || !b.box) continue;
            assert.equal(
                rectsOverlap(a.box, b.box),
                false,
                `${vp.name}: "${a.label}" (${JSON.stringify(a.box)}) overlaps "${b.label}" (${JSON.stringify(b.box)})`,
            );
        }
    }
}

async function maybeShot(page, filename) {
    if (!SCREENSHOT_DIR) return;
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename) });
}

async function visibleBox(locator) {
    if (!(await locator.isVisible().catch(() => false))) return null;
    return await locator.boundingBox();
}

async function runViewport(browser, vp) {
    console.log(`\n=== ${vp.name} (${vp.width}x${vp.height}) -> ${TARGET_URL} ===`);
    const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });

    const gas = page.locator('[aria-label="Accelerator"]');
    await gas.waitFor({ state: "visible" });
    const telemetry = () => page.evaluate(() => window.kolmoMcp.getState());
    const initial = await telemetry();
    assert.equal(initial.mode, "car");
    assert.equal(initial.perspective, "fps");
    const canvas = page.locator('canvas').first();
    const scene = await canvas.elementHandle();
    await page.getByRole("button", { name: "Edit avatar" }).tap();
    await page.getByText(/Stature:/).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Close Studio" }).tap();
    await gas.waitFor({ state: "visible" });

    // 1. The scene opens directly. Open its menu before checking the resume action.
    await page.getByRole("button", { name: "Open Kolmo Menu" }).tap();
    const startBtn = page.locator('button[data-start="true"]');
    await startBtn.waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForTimeout(250);
    const stopped = await telemetry();
    await page.waitForTimeout(350);
    assert.deepEqual((await telemetry()).actorPosition, stopped.actorPosition, "physics continued in the menu");
    const startBox = await startBtn.boundingBox();
    assertInsideViewport(startBox, vp, "Play button");
    await maybeShot(page, `${vp.slug}-1-menu.png`);
    console.log(`  ✓ Play button visible (${Math.round(startBox.width)}x${Math.round(startBox.height)})`);

    // 2. Tap Play -> lands directly in the Group B Rally car on the Speedway grid
    await startBtn.tap();
    await page.waitForSelector("canvas", { state: "visible", timeout: 15_000 });

    assert.ok(await scene.evaluate((el) => el.isConnected), "resuming replaced the scene");
    assert.equal((await telemetry()).pilotedVehicleId, initial.pilotedVehicleId);
    await page.getByRole("button", { name: /Map/ }).tap();
    const radar = page.getByRole("group", { name: "Radar" });
    await radar.locator("canvas").waitFor({ state: "visible" });
    const brake = page.locator('[aria-label="Brake"]');
    const exitVeh = page.locator('[aria-label="Exit vehicle"]');
    const stick = page.locator('[aria-label="Movement thumbstick"]');
    await gas.waitFor({ state: "visible", timeout: 15_000 });
    await brake.waitFor({ state: "visible", timeout: 15_000 });
    await exitVeh.waitFor({ state: "visible", timeout: 15_000 });

    const gasBox = await gas.boundingBox();
    const brakeBox = await brake.boundingBox();
    const exitBox = await exitVeh.boundingBox();
    const stickBox = await stick.boundingBox();
    const headerBox = await page.locator(".kolmo-mode-header").boundingBox();
    const radarBox = await radar.boundingBox();
    const hudStripBox = await visibleBox(page.locator('button[data-kolmo-hud="true"]:has-text("Race")'));

    assertInsideViewport(gasBox, vp, "Accelerator pedal");
    assertInsideViewport(brakeBox, vp, "Brake pedal");
    assertInsideViewport(exitBox, vp, "Exit vehicle button");
    assertInsideViewport(stickBox, vp, "Steering thumbstick");
    assertInsideViewport(headerBox, vp, "Mode header pill");
    assertInsideViewport(radarBox, vp, "Radar");
    assertInsideViewport(hudStripBox, vp, "Template HUD strip");

    const utilities = [];
    for (const label of ["Toggle headlights", "Toggle camera perspective", "Hide HUD"]) {
        const box = await page.locator(`[aria-label="${label}"]`).boundingBox();
        assertInsideViewport(box, vp, label);
        utilities.push({ label, box });
    }
    assertNoPairwiseOverlap(
        [
            ...utilities,
            { label: "Mode header", box: headerBox },
            { label: "Template HUD strip", box: hudStripBox },
            { label: "Radar", box: radarBox },
            { label: "Accelerator", box: gasBox },
            { label: "Brake", box: brakeBox },
            { label: "Exit vehicle", box: exitBox },
            { label: "Thumbstick", box: stickBox },
        ],
        vp,
    );

    await page.waitForTimeout(1000);
    await maybeShot(page, `${vp.slug}-2-spawn-in-car.png`);
    console.log(`  ✓ Spawned on road in car; header, HUD strip, radar & pedals non-overlapping`);

    const switchCamera = page.locator('[aria-label="Toggle camera perspective"]');
    for (const view of ["tps", "fps"]) {
        await switchCamera.tap();
        await page.waitForFunction((expected) => window.kolmoMcp.getState().perspective === expected, view, { timeout: 5000 });
        assert.equal((await telemetry()).pilotedVehicleId, initial.pilotedVehicleId);
    }
    const start = await telemetry();
    // 3. Floor Accelerator so the vehicle drives down the grid
    await page.mouse.move(gasBox.x + gasBox.width * 0.5, gasBox.y + gasBox.height * 0.5);
    await page.mouse.down();
    console.log("  → Flooring Accelerator for 3.2s...");
    await page.waitForTimeout(3200);
    await page.mouse.up();
    const end = await telemetry();
    const distance = Math.hypot(...end.actorPosition.map((p, i) => p - start.actorPosition[i]));
    assert.ok(distance > 1, `vehicle only traveled ${distance} m`);
    console.log(`  ✓ Moved ${distance.toFixed(1)} m, speed ${end.speedKmh} km/h`);
    await maybeShot(page, `${vp.slug}-3-after-drive.png`);

    // 4. Tap Exit vehicle -> verify on-foot touch controls (Jump, Fire/Toolgun) & zero overlap
    await exitVeh.tap();
    const jump = page.locator('[aria-label="Jump"]');
    const fire = page.locator('[aria-label="Use tool or fire"]');
    await jump.waitFor({ state: "visible", timeout: 10_000 });
    await fire.waitFor({ state: "visible", timeout: 10_000 });
    const jumpBox = await jump.boundingBox();
    const fireBox = await fire.boundingBox();
    assertInsideViewport(jumpBox, vp, "Jump button");
    assertInsideViewport(fireBox, vp, "Fire/Toolgun button");
    assertNoPairwiseOverlap(
        [
            { label: "Mode header", box: headerBox },
            { label: "Radar", box: await radar.boundingBox() },
            { label: "Jump", box: jumpBox },
            { label: "Fire/Toolgun", box: fireBox },
            { label: "Thumbstick", box: await visibleBox(stick) },
        ],
        vp,
    );
    await page.waitForTimeout(600);
    await maybeShot(page, `${vp.slug}-4-on-foot.png`);
    console.log(`  ✓ Exited vehicle and checked on-foot controls`);

    assert.equal(pageErrors.length, 0, `${vp.name}: uncaught page errors: ${pageErrors.join("; ")}`);
    assert.equal(consoleErrors.length, 0, `${vp.name}: console errors: ${consoleErrors.join("; ")}`);
    console.log(`  ✓ Zero page errors and zero console errors`);
    await context.close();
}

const browser = await chromium.launch({
    ...(PLAYWRIGHT_CHANNEL ? { channel: PLAYWRIGHT_CHANNEL } : {}),
    headless: HEADLESS,
});

try {
    for (const vp of VIEWPORTS) {
        await runViewport(browser, vp);
    }
    console.log("\nALL MULTI-VIEWPORT VISUAL CHECKS PASSED.");
} finally {
    await browser.close();
}
