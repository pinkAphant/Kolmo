import assert from "node:assert/strict";
import fs from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const packageJson = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

const runtimeExports = Object.entries(packageJson.exports).filter(
  ([, target]) => target && typeof target === "object" && "import" in target,
);

assert.ok(runtimeExports.length > 0, "package.json must declare runtime exports");

const EXPECTED_SYMBOLS = {
  ".": ["Game", "Actor", "Vehicle", "compileKolmogorovCarBundle"],
  "./cars": ["compileKolmogorovCarBundle", "packKolmogorovGene", "parseKolmogorovGene"],
  "./cad": ["makeChamferBox", "computeSignedGeometryVolume", "buildKhrSpecsForVehicle"],
  "./water": ["BuoyancySolver", "WaveField"],
  "./mcp-server": ["createKolmoMcpServer"],
  "./replay": ["KolmoSceneReplay"],
};

test("every declared runtime export imports non-empty bindings and ships its .d.ts file", async (t) => {
  for (const [subpath, target] of runtimeExports) {
    const specifier = `${packageJson.name}${subpath === "." ? "" : subpath.slice(1)}`;
    await t.test(specifier, async () => {
      const module = await import(specifier);
      const exportedKeys = Object.keys(module);
      assert.ok(exportedKeys.length > 0, `${specifier} exported 0 runtime bindings`);
      for (const expected of EXPECTED_SYMBOLS[subpath] ?? []) {
        assert.ok(expected in module, `${specifier} missing expected export "${expected}"`);
      }
      if (target.types) {
        const dtsUrl = new URL(`../${target.types}`, import.meta.url);
        assert.equal(fs.existsSync(dtsUrl), true, `${specifier} missing types file ${target.types}`);
        assert.ok(fs.statSync(dtsUrl).size > 0, `${specifier} empty types file ${target.types}`);
      }
    });
  }
});
