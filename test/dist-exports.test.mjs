import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const packageJson = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

const runtimeExports = Object.entries(packageJson.exports).filter(
  ([, target]) => target && typeof target === "object" && "import" in target,
);

assert.ok(runtimeExports.length > 0, "package.json must declare runtime exports");

test("every declared runtime export imports from the built package under Node", async (t) => {
  for (const [subpath] of runtimeExports) {
    const specifier = `${packageJson.name}${subpath === "." ? "" : subpath.slice(1)}`;
    await t.test(specifier, async () => {
      const module = await import(specifier);
      assert.equal(typeof module, "object");
    });
  }
});
