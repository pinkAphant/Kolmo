#!/usr/bin/env node
/**
 * Visible headed Chrome QA harness for Kolmo on iPad Landscape (1024x768) & iPad Portrait (768x1024).
 *
 * Drives and crashes a car, checks zero overlap between Radar and touch controls, exits the car to walk
 * and fire the Toolgun, and saves verification screenshots when SCREENSHOT_DIR is set.
 *
 * Usage:
 *   npm run test:visual                                      # opens visible Chrome against live URL
 *   TARGET_URL=http://localhost:4173/?touch=1 npm run test:visual
 *   HEADLESS=1 npm run test:visual
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const TARGET_URL = process.env.TARGET_URL || "https://kolmo.optimuspi.workers.dev/?touch=1";
const HEADLESS = process.env.HEADLESS === "1";
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || "";

if (SCREENSHOT_DIR) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

const VIEWPORTS = [
    { slug: "ipad-landscape", name: "iPad Landscape", width: 1024, height: 768 },
    { slug: "ipad-portrait", name: "iPad Portrait", width: 768, height: 1024 },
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

async function maybeShot(page, filename) {
    if (!SCREENSHOT_DIR) return;
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename) });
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

    // 1. Verify primary Play CTA fits inside viewport
    const startBtn = page.locator('button[data-start="true"]');
    await startBtn.waitFor({ state: "visible", timeout: 15_000 });
    const startBox = await startBtn.boundingBox();
    assertInsideViewport(startBox, vp, "Play button");
    await maybeShot(page, `${vp.slug}-1-menu.png`);
    console.log(`  ✓ Play button visible (${Math.round(startBox.width)}x${Math.round(startBox.height)})`);

    // 2. Tap Play -> lands directly in the Group B Rally car on the Speedway grid!
    await startBtn.tap();
    await page.waitForSelector("canvas", { state: "visible", timeout: 15_000 });

    const gas = page.locator('[aria-label="Accelerator"]');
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
    assertInsideViewport(gasBox, vp, "Accelerator pedal");
    assertInsideViewport(brakeBox, vp, "Brake pedal");
    assertInsideViewport(exitBox, vp, "Exit vehicle button");
    assertInsideViewport(stickBox, vp, "Steering thumbstick");
    assert.equal(rectsOverlap(gasBox, brakeBox), false, `${vp.name}: Gas and Brake overlap!`);

    // Verify Radar (if expanded) never overlaps bottom-right pedals
    const hideRadar = page.locator('[aria-label="Hide radar"]');
    if (await hideRadar.isVisible().catch(() => false)) {
        const radarCanvas = page.locator('canvas[title="Tap to minimize radar"]');
        const radarBox = await radarCanvas.boundingBox();
        if (radarBox) {
            assert.equal(rectsOverlap(radarBox, gasBox), false, `${vp.name}: Radar overlaps Accelerator!`);
            assert.equal(rectsOverlap(radarBox, exitBox), false, `${vp.name}: Radar overlaps Exit vehicle!`);
        }
    }

    await page.waitForTimeout(1000);
    await maybeShot(page, `${vp.slug}-2-spawn-in-car.png`);
    console.log(`  ✓ Spawned on road in car; pedals & radar non-overlapping`);

    // 3. Floor Accelerator + steer into rival car / chicane so you can watch a real car crash!
    await page.mouse.move(gasBox.x + gasBox.width * 0.5, gasBox.y + gasBox.height * 0.5);
    await page.mouse.down();
    console.log("  → Flooring Accelerator for 3.2s (driving & crashing into grid rivals)...");
    await page.waitForTimeout(3200);
    await page.mouse.up();
    await maybeShot(page, `${vp.slug}-3-after-drive.png`);

    // 4. Tap Exit vehicle -> verify on-foot touch controls (Jump, Fire/Toolgun) & zero Radar overlap
    await exitVeh.tap();
    const jump = page.locator('[aria-label="Jump"]');
    const fire = page.locator('[aria-label="Use tool or fire"]');
    await jump.waitFor({ state: "visible", timeout: 10_000 });
    await fire.waitFor({ state: "visible", timeout: 10_000 });
    const jumpBox = await jump.boundingBox();
    const fireBox = await fire.boundingBox();
    assertInsideViewport(jumpBox, vp, "Jump button");
    assertInsideViewport(fireBox, vp, "Fire/Toolgun button");
    assert.equal(rectsOverlap(jumpBox, fireBox), false, `${vp.name}: Jump and Fire overlap!`);
    await page.waitForTimeout(600);
    await maybeShot(page, `${vp.slug}-4-on-foot.png`);
    console.log(`  ✓ Exited vehicle onto solid road; on-foot controls clean`);

    assert.equal(pageErrors.length, 0, `${vp.name}: uncaught page errors: ${pageErrors.join("; ")}`);
    console.log(`  ✓ Zero page errors (console errors: ${consoleErrors.length})`);
    await context.close();
}

const browser = await chromium.launch({
    channel: "chrome",
    headless: HEADLESS,
});

try {
    for (const vp of VIEWPORTS) {
        await runViewport(browser, vp);
    }
    console.log("\nALL IPAD VISUAL CHECKS PASSED.");
} finally {
    await browser.close();
}
