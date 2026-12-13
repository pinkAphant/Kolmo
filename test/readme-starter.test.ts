import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

const KOLMO_DIST_PATHS = {
  "@pinkaphant/kolmo": [path.join(ROOT, "dist/index.d.ts")],
  "@pinkaphant/kolmo/aircraft": [path.join(ROOT, "dist/aircraft/index.d.ts")],
  "@pinkaphant/kolmo/authoring": [path.join(ROOT, "dist/authoring/index.d.ts")],
  "@pinkaphant/kolmo/autorig": [path.join(ROOT, "dist/autorig.d.ts")],
  "@pinkaphant/kolmo/blades": [path.join(ROOT, "dist/melee/index.d.ts")],
  "@pinkaphant/kolmo/buildings": [path.join(ROOT, "dist/buildings/index.d.ts")],
  "@pinkaphant/kolmo/cad": [path.join(ROOT, "dist/cad/index.d.ts")],
  "@pinkaphant/kolmo/cars": [path.join(ROOT, "dist/cars/index.d.ts")],
  "@pinkaphant/kolmo/decals": [path.join(ROOT, "dist/decals.d.ts")],
  "@pinkaphant/kolmo/ecs": [path.join(ROOT, "dist/ecs/index.d.ts")],
  "@pinkaphant/kolmo/firearms": [path.join(ROOT, "dist/armory/index.d.ts")],
  "@pinkaphant/kolmo/gate": [path.join(ROOT, "dist/gate.d.ts")],
  "@pinkaphant/kolmo/mcp": [path.join(ROOT, "dist/mcp/index.d.ts")],
  "@pinkaphant/kolmo/people": [path.join(ROOT, "dist/people/index.d.ts")],
  "@pinkaphant/kolmo/radar": [path.join(ROOT, "dist/radar.d.ts")],
  "@pinkaphant/kolmo/remix": [path.join(ROOT, "dist/remix.d.ts")],
  "@pinkaphant/kolmo/replay": [path.join(ROOT, "dist/replay/index.d.ts")],
  "@pinkaphant/kolmo/screens": [path.join(ROOT, "dist/screens/index.d.ts")],
  "@pinkaphant/kolmo/shatter": [path.join(ROOT, "dist/shatter.d.ts")],
  "@pinkaphant/kolmo/suika": [path.join(ROOT, "dist/suika.d.ts")],
  "@pinkaphant/kolmo/vault": [path.join(ROOT, "dist/vault/index.d.ts")],
  "@pinkaphant/kolmo/vehicle-damage": [path.join(ROOT, "dist/vehicleDamage.d.ts")],
  "@pinkaphant/kolmo/vite": [path.join(ROOT, "dist/vite.d.ts")],
  "@pinkaphant/kolmo/water": [path.join(ROOT, "dist/water.d.ts")],
  "@pinkaphant/kolmo/water/react": [path.join(ROOT, "dist/water-react.d.ts")],
  "@pinkaphant/kolmo/watercraft": [path.join(ROOT, "dist/watercraft/index.d.ts")],
  "@pinkaphant/kolmo/world": [path.join(ROOT, "dist/world.d.ts")],
};

function runTsc(tsconfigPath: string): void {
  const tscBin = path.join(ROOT, "node_modules", ".bin", "tsc");
  const res = spawnSync(tscBin, ["-p", tsconfigPath, "--noEmit"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `tsc failed for ${tsconfigPath}:\n${res.stdout}\n${res.stderr}`);
}

test("README.md Quickstart 20-line starter compiles with 0 TypeScript errors against dist/", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "dist/index.d.ts")), "dist/index.d.ts must exist (run npm run build)");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const match = readme.match(/## Quickstart \(`src\/App\.tsx`\)\s+```tsx\n([\s\S]*?)```/);
  assert.ok(match && match[1], "README.md must contain a ```tsx Quickstart block");

  const tmpDir = fs.mkdtempSync(path.join(ROOT, ".tmp-kolmo-readme-starter-"));
  try {
    const appPath = path.join(tmpDir, "App.tsx");
    fs.writeFileSync(appPath, match[1], "utf8");

    const cfgPath = path.join(tmpDir, "tsconfig.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            jsx: "react-jsx",
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            paths: KOLMO_DIST_PATHS,
          },
          include: [appPath],
        },
        null,
        2,
      ),
    );

    runTsc(cfgPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("all 6 templates/*/tsconfig.json compile with 0 TypeScript errors against dist/", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "dist/index.d.ts")), "dist/index.d.ts must exist (run npm run build)");
  const templates = ["road", "tugline", "longline", "dust", "demolition", "evolution"] as const;
  const tmpDir = fs.mkdtempSync(path.join(ROOT, ".tmp-kolmo-tpl-tsc-"));
  try {
    for (const tpl of templates) {
      const tplDir = path.join(ROOT, "templates", tpl);
      const cfgPath = path.join(tmpDir, `tsconfig.${tpl}.json`);
      fs.writeFileSync(
        cfgPath,
        JSON.stringify(
          {
            extends: path.join(tplDir, "tsconfig.json"),
            compilerOptions: {
              baseUrl: ROOT,
              paths: KOLMO_DIST_PATHS,
            },
            include: [path.join(tplDir, "src"), path.join(tplDir, "vite.config.ts")],
          },
          null,
          2,
        ),
      );
      runTsc(cfgPath);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
