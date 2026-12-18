// Run after npm run site:build. Exercise the production chunks, without a
// Cloudflare account, external network, a running dev server or saved data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, basename } from "node:path";
import { chromium } from "playwright";
import { disposeKhrBundle, loadKhrGlb, parseGlbJson, validateKhrGlb } from "../src/cad/khr/index.ts";

import { server } from "./stations-server.mjs";

const routes = ["garage", "flight", "world", "house", "body", "marina", "armory", "melee"];
const selected = process.argv.slice(2);
const browser = await chromium.launch({
  channel: process.env.KOLMO_BROWSER || "chrome",
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;

let garageFile;
async function exercise(route) {
  assert.ok(route === "urban" || routes.includes(route), "Unknown route " + route);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => { errors.push(dialog.message()); void dialog.dismiss(); });
  page.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + r.url()); });
  page.on("console", m => {
    if (m.type() === "error" && !m.text().includes("ERR_FAILED")) errors.push(m.text().slice(0, 250));
  });
  await page.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  const scope = page.locator(".km-content");
  const label = name => scope.getByText(name, { exact: true }).first();
  const input = accept => scope.locator('input[type=file][accept*="' + accept + '"]').first();
  const upload = (file, accept = ".glb") => input(accept).setInputFiles(file);
  const imported = name => scope.getByText(name, { exact: false }).first().waitFor();
  async function download(button, ext = "glb") {
    const failed = scope.getByText(/^(?:GLB export failed|Export rejected|Export error|Ragdoll GLB validation failed|Nothing is ready to export)/).first();
    const [dl] = await Promise.all([Promise.race([
      page.waitForEvent("download", { timeout: 60000 }),
      failed.waitFor({ timeout: 61000 }).then(async () => { throw Error(await failed.innerText()); }),
    ]), button.click()]);
    const buffer = await readFile(await dl.path());
    if (route === "world" && process.env.KOLMO_TEST_OUTPUT) {
      await dl.saveAs(resolve(process.env.KOLMO_TEST_OUTPUT, basename(dl.suggestedFilename())));
    }
    const bytes = Uint8Array.from(buffer).buffer;
    const check = validateKhrGlb(bytes);
    assert.ok(check.valid, JSON.stringify(check.issues.slice(0, 4)));
    const model = await loadKhrGlb(bytes);
    try {
      assert.ok(model.scene.children.length, "empty scene");
      if (ext === "glb") assert.ok(model.bodies.length, "missing KHR bodies");
      if (route === "garage" || route === "flight") {
        const nodes = parseGlbJson(bytes).nodes;
        const rotor = route === "garage" ? "OMI_vehicle_wheel" : "OMI_vehicle_thruster";
        const parts = nodes.filter(n => n.extensions?.[rotor]);
        assert.ok(parts.length > 0 && parts.every(n => n.extras?.ecctrl?.id === n.name), "missing extras.ecctrl");
        if (route === "garage") assert.ok(parts.some(n => n.extras.ecctrl.lngSlipRatioCurveData?.points.length));
        else assert.ok(parts.some(n => n.extras.ecctrl.spinVisual));
      }
      console.log(route, dl.suggestedFilename(), buffer.length, "bytes,", model.bodies.length, "bodies");
    } finally {
      disposeKhrBundle(model);
    }
    return { name: "reopen-" + route + "." + ext, mimeType: "model/gltf-binary", buffer };
  }
  try {
    await page.goto(origin + "/?play=" + (route === "urban" ? "world" : route), { waitUntil: "domcontentloaded" });
    await scope.locator("canvas").first().waitFor();
    if (route === "urban") {
      await label("URBAN · KHR").click();
      await page.waitForFunction(() => window.__URBAN_MECHANISMS__?.ready, undefined, { timeout: 45000 });
      await label("Call 1").click();
      await label("Toggle bridge").click();
      await page.waitForFunction(() => {
        const { elevator, drawbridge } = window.__URBAN_MECHANISMS__.snapshot();
        return Math.abs(elevator.liftCoordinate - 3) < 0.035 && drawbridge.state === "open";
      }, undefined, { timeout: 90000 });
      console.log("PASS World elevator and drawbridge");
    } else if (route === "garage" || route === "flight") {
      const file = await download(scope.locator('button[title*="Export binary"]').first());
      if (process.env.KOLMO_TEST_OUTPUT) {
        await page.screenshot({ path: resolve(process.env.KOLMO_TEST_OUTPUT, route + ".jpg"), quality: 94 });
      }
      await label("Test").click();
      await imported(/m\/s/);
      if (route === "garage") {
        garageFile = file;
        const pause = scope.getByTitle("Pause physics");
        const slow = scope.getByTitle("TimeControl 0.25x");
        await pause.click();
        await slow.click();
        await pause.click();
        await slow.click();
        await upload(file, ".kolmo-garage.json");
        await imported(/Driving native KHR reopen-garage/);
      } else {
        await label("Paint").click();
        await upload(file);
        await label("Confirm & Bake").click();
        await imported(/Loaded reopen-flight/);
      }
    } else if (route === "house") {
      await label("Furnish").click();
      await imported(/Showing .* of 3,268 models/);
      const loaded = page.waitForResponse(r => /\/house\/.*\.glb$/.test(r.url()) && r.ok());
      await label("Scramble").click();
      const response = await loaded;
      console.log("House catalog source", new URL(response.url()).pathname);
      const file = await download(label("Export .glb"));
      await label("Import").click();
      await upload(file);
      await imported(file.name);
    } else if (route === "body") {
      await imported(/Imported kolmo-/);
      await download(label("Ragdoll"));
      const file = await download(label("VRM"), "vrm");
      await upload(file, ".bvh");
      await label("Mount as Character").click();
      await imported(/Imported reopen-body/);
    } else if (route === "marina") {
      const file = await download(scope.locator('button[title*="Validate and export"]'));
      await label("Segment Blob").click();
      await upload(file);
      await imported(file.name);
    } else if (route === "world") {
      const file = await download(label("GLB"));
      await upload(file);
      await imported(/Loaded scene asset reopen-world/);
      if (garageFile) {
        await upload(garageFile);
        await imported(/Spawned scene vehicle reopen-garage \(4w/);
        console.log("PASS Garage to World");
      }
    } else {
      const file = await download(label(route === "armory" ? "Export .glb" : "Export GLB"));
      if (route === "melee") await label("Import GLB").click();
      await upload(file);
      await imported(file.name);
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.ok(await scope.locator("canvas").first().isVisible(), "preview disappeared");
    assert.deepEqual([...new Set(errors)], []);
    console.log("PASS", route);
  } catch (error) {
    if (route === "urban") console.error(await page.evaluate(() => window.__URBAN_MECHANISMS__?.snapshot()).catch(() => null));
    const body = await scope.innerText({ timeout: 1500 }).catch(() => "");
    console.error("FAIL", route, error.message.slice(0, 380), [...new Set(errors)].slice(0, 3),
      body.slice(0, 300), body.slice(-180));
    process.exitCode = 1;
  } finally {
    await page.close();
  }
}

try {
  for (const route of selected.length ? selected : routes) await exercise(route);
} finally {
  await browser.close();
  server.close();
}
