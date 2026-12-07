#!/usr/bin/env node
/**
 * Single-repo multi-package publisher for Kolmo (`pinkAphant/Kolmo`):
 * Publishes `@pinkaphant/kolmo`, `@pinkaphant/create-kolmo`, and `create-kolmo`
 * directly from this repository using `bin/kolmo.mjs` and `templates/`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(import.meta.dirname, "..");
const isWin = process.platform === "win32";
const dryRun = process.argv.includes("--dry-run");
const skipMain = process.argv.includes("--create-only");

function run(cmd, args, cwd = repoRoot) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: isWin,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const createVersion = process.env.KOLMO_CREATE_VERSION || rootPkg.version;
const pubArgs = ["publish", "--access", "public", ...(dryRun ? ["--dry-run"] : [])];

if (!skipMain) {
  console.log(`\n1/3 Publishing ${rootPkg.name}@${rootPkg.version} from ${repoRoot}...`);
  run("npm", pubArgs, repoRoot);
}

for (const [step, pkgName] of [
  ["2/3", "@pinkaphant/create-kolmo"],
  ["3/3", "create-kolmo"],
]) {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-create-pkg-"));
  try {
    fs.mkdirSync(path.join(stageDir, "bin"), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, "bin/kolmo.mjs"), path.join(stageDir, "bin/kolmo.mjs"));
    fs.cpSync(path.join(repoRoot, "templates"), path.join(stageDir, "templates"), { recursive: true });
    for (const doc of ["LICENSE", "README.md"]) {
      const src = path.join(repoRoot, doc);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(stageDir, doc));
    }

    const manifest = {
      name: pkgName,
      version: createVersion,
      description: `Scaffold a @pinkaphant/kolmo 3D physics game in one command (published directly from pinkAphant/Kolmo).`,
      license: rootPkg.license || "MIT",
      type: "module",
      engines: rootPkg.engines || { node: ">=22" },
      bin: {
        "create-kolmo": "./bin/kolmo.mjs",
      },
      files: ["bin", "templates", "LICENSE", "README.md"],
      publishConfig: { access: "public" },
      repository: rootPkg.repository,
      keywords: ["kolmo", "khr3", "react-three-fiber", "rapier", "ecctrl", "gamedev", "create"],
    };
    fs.writeFileSync(path.join(stageDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");

    console.log(`\n${step} Publishing ${pkgName}@${createVersion} directly from Kolmo/templates...`);
    run("npm", pubArgs, stageDir);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
