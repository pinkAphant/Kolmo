// Production integration checks: navigation must use the actual launcher controls.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { STATIONS } from "../site/src/stations.ts";
import { server } from "./stations-server.mjs";

const output = "/tmp/kolmo-workspace-checks";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const failures = [];
async function check(name, run) {
  if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return;
  try { await run(); console.log("PASS", name); }
  catch (error) { failures.push(name); console.error("FAIL", name, error.message); }
}
async function createPage(options = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...options });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("response", r => { if (r.url().startsWith(origin) && r.status() >= 400) errors.push(r.status() + " " + r.url()); });
  await page.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  return { page, errors };
}
async function ready(page, id) {
  await page.locator('.km-content[data-station="' + id + '"] canvas').first().waitFor();
  await page.waitForFunction(() => !document.querySelector(".km-content .km-message"));
  assert.equal(await page.locator('.km-content [role="alert"]').count(), 0);
  const panel = { tools: "Toolgun Mode", catalog: "Garage Vehicles", import: "Blue arrow points forward", person: "Stature:" }[id];
  if (panel) await page.getByRole("dialog", { name: "Kolmo Studio" }).getByText(panel, { exact: false }).first().waitFor();
}
async function launch(page, station) {
  const menu = page.getByRole("dialog", { name: "Kolmo Main Menu" });
  const current = await page.locator(".km-content").getAttribute("data-station");
  const canvas = await page.locator(".km-content canvas").first().elementHandle();
  await menu.getByRole("button", { name: station.group, exact: true }).click();
  const radio = menu.getByRole("radio", { name: station.label, exact: true });
  if (await radio.getAttribute("aria-checked") !== "true") await radio.click();
  assert.equal(await page.locator(".km-content").getAttribute("data-station"), current, "preview navigated away from editor");
  if (canvas) assert.equal(await canvas.evaluate(c => c.isConnected), true, "preview unmounted canvas");
  await canvas?.dispose();
  await menu.locator("[data-start]").click();
  await menu.waitFor({ state: "hidden" });
  await ready(page, station.id);
}
try {
  for (const station of STATIONS) await check("direct " + station.id, async () => {
    const { page, errors } = await createPage();
    try {
      await page.goto(origin + "/?play=" + station.id);
      await ready(page, station.id);
      assert.equal(await page.getByRole("dialog", { name: "Kolmo Main Menu" }).count(), 0);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
  await check("all 22 destinations through menu", async () => {
    const { page, errors } = await createPage();
    try {
      await page.goto(origin + "/");
      for (const station of STATIONS) {
        if (!await page.getByRole("dialog", { name: "Kolmo Main Menu" }).count()) await page.getByRole("button", { name: "Open Kolmo Menu" }).click();
        await launch(page, station);
        console.log("  MENU", station.id);
      }
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
  await check("recipe state, focus, keyboard isolation, playtest and return", async () => {
    const { page, errors } = await createPage({ reducedMotion: "reduce" });
    try {
      await page.goto(origin + "/?play=people");
      await ready(page, "people");
      const height = page.locator('.cad-control input[type="range"]').first();
      await height.focus();
      await height.press("ArrowRight");
      const value = await height.inputValue();
      await page.locator(".km-content canvas").evaluate(c => { c.dataset.preserved = "yes"; });
      await page.evaluate(() => { window.menuLeakedKeys = 0; window.addEventListener("keydown", () => window.menuLeakedKeys++); });
      await height.press("Escape");
      const menu = page.getByRole("dialog", { name: "Kolmo Main Menu" });
      await menu.getByRole("button", { name: "Vehicles", exact: true }).click();
      await menu.getByRole("radio", { name: "Garage", exact: true }).focus();
      await page.keyboard.press("ArrowDown");
      assert.equal(await menu.getByRole("radio", { name: "Wheel Lab", exact: true }).getAttribute("aria-checked"), "true");
      await page.keyboard.press("End");
      assert.equal(await menu.getByRole("radio", { name: "Marina", exact: true }).getAttribute("aria-checked"), "true");
      await menu.getByRole("link", { name: "GitHub" }).focus();
      await page.keyboard.press("Tab");
      assert.equal(await menu.locator("button").first().evaluate(e => e === document.activeElement), true);
      assert.equal(await page.evaluate(() => window.menuLeakedKeys), 0);
      assert.equal(await page.locator(".km-content").getAttribute("inert"), "");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      assert.equal(await height.inputValue(), value);
      assert.equal(await height.evaluate(e => e === document.activeElement), true);
      assert.equal(await page.locator(".km-content canvas").getAttribute("data-preserved"), "yes");
      await page.getByRole("button", { name: "Test in World", exact: true }).click();
      await ready(page, "test");
      await page.getByRole("button", { name: "Edit recipe", exact: true }).click();
      await ready(page, "people");
      assert.equal(await height.inputValue(), value);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
  await check("runtime panel preservation and playtest transition", async () => {
    const { page, errors } = await createPage({ reducedMotion: "reduce" });
    try {
      await page.goto(origin + "/?play=person");
      await ready(page, "person");
      const panel = page.getByRole("dialog", { name: "Kolmo Studio" });
      const stature = panel.locator('input[type="range"]').first();
      await stature.focus(); await stature.press("ArrowRight");
      const value = await stature.inputValue();
      await stature.press("Escape");
      await page.getByRole("dialog", { name: "Kolmo Main Menu" }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await stature.inputValue(), value);
      await page.getByRole("button", { name: "Open Kolmo Menu" }).click();
      await launch(page, STATIONS.find(s => s.id === "test"));
      await panel.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => document.pointerLockElement === null), true);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
  await check("history, reload, route aliases and Wheel Lab", async () => {
    const { page, errors } = await createPage({ reducedMotion: "reduce" });
    try {
      for (const path of ["/wheel-lab", "/wheel-lab.html", "/?mode=wheels", "/?view=wheels"]) {
        await page.goto(origin + path); await ready(page, "wheels");
      }
      await page.getByRole("button", { name: "Open Kolmo Menu" }).click();
      await launch(page, STATIONS.find(s => s.id === "people"));
      await page.goBack(); await ready(page, "wheels");
      await page.goForward(); await ready(page, "people");
      await page.reload(); await ready(page, "people");
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
  for (const mobile of [false, true]) await check(mobile ? "mobile modal layout" : "desktop modal layout", async () => {
    const { page, errors } = await createPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile });
    try {
      await page.goto(origin + "/?play=people&menu=1");
      const menu = page.getByRole("dialog", { name: "Kolmo Main Menu" });
      await menu.waitFor();
      for (const group of [...new Set(STATIONS.map(s => s.group))]) {
        await menu.getByRole("button", { name: group, exact: true }).click();
        const buttons = menu.locator("button:visible");
        for (const button of await buttons.all()) {
          await button.scrollIntoViewIfNeeded();
          const box = await button.boundingBox();
          assert.ok(box && box.x >= 0 && box.x + box.width <= (mobile ? 391 : 1441), "horizontal clipping: " + await button.innerText());
        }
      }
      await menu.evaluate(e => { e.scrollTop = 0; });
      await page.screenshot({ path: output + (mobile ? "/mobile.png" : "/desktop.png"), fullPage: true });
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
} finally {
  await browser.close(); server.close();
}
console.log("Screenshots:", output);
if (failures.length) { console.error("Failed checks:", failures.join(", ")); process.exitCode = 1; }
