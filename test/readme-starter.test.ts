import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
  readonly name: string;
  readonly exports: Record<string, { readonly types?: string } | string>;
};

const KOLMO_DIST_PATHS: Record<string, string[]> = Object.fromEntries(
  Object.entries(PKG.exports)
    .filter((entry): entry is [string, { readonly types: string }] => typeof entry[1] === "object" && Boolean(entry[1]?.types))
    .map(([subpath, target]) => [
      `${PKG.name}${subpath === "." ? "" : subpath.slice(1)}`,
      [path.join(ROOT, target.types)],
    ]),
);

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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-readme-starter-"));
  try {
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(tmpDir, "node_modules"), "dir");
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
            baseUrl: ROOT,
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

test("all 5 templates/*/tsconfig.json compile with 0 TypeScript errors against dist/", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "dist/index.d.ts")), "dist/index.d.ts must exist (run npm run build)");
  const templates = ["road", "tugline", "longline", "dust", "demolition"] as const;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-tpl-tsc-"));
  try {
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(tmpDir, "node_modules"), "dir");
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
