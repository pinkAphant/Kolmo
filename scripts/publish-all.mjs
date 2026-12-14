#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { copyTemplateTree } from "../bin/template-files.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const isWin = process.platform === "win32";
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const packOnly = args.includes("--pack-only");
const publishCandidates = args.includes("--publish-candidates");
const directPublish = args.includes("--publish");
const skipMain = args.includes("--create-only");
const packDirArg = args.includes("--pack-dir") ? args[args.indexOf("--pack-dir") + 1] : undefined;
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const createVersion = process.env.KOLMO_CREATE_VERSION || rootPkg.version;
const manifestFilename = "release-candidates.json";

const budgets = {
  "@pinkaphant/kolmo": { entries: 500, packed: 16_777_216, unpacked: 50_331_648 },
  "@pinkaphant/create-kolmo": { entries: 500, packed: 8_388_608, unpacked: 25_165_824 },
  "create-kolmo": { entries: 500, packed: 8_388_608, unpacked: 25_165_824 },
};

function npmArgs(commandArgs) {
  return { command: "npm", args: commandArgs, shell: isWin };
}

function isAlreadyPublished(name, version) {
  const invocation = npmArgs(["view", `${name}@${version}`, "version"]);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: repoRoot,
    shell: invocation.shell,
    encoding: "utf8",
  });
  return result.status === 0 && result.stdout.trim().includes(version);
}

function runPublish(candidate, tarball) {
  if (isAlreadyPublished(candidate.name, candidate.version)) {
    console.log(`${candidate.name}@${candidate.version} is already published on npm; skipping duplicate publish.`);
    return;
  }
  const publishFlags = ["publish", tarball, "--access", "public"];
  if (process.env.GITHUB_ACTIONS === "true") {
    publishFlags.push("--provenance");
  }
  const invocation = npmArgs(publishFlags);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: invocation.shell,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function packNpmPackage(cwd, destination) {
  const invocation = npmArgs(["pack", "--ignore-scripts", "--json", "--pack-destination", destination]);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd,
    shell: invocation.shell,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`npm pack failed in ${cwd}: ${result.stderr || result.stdout}`);
  const parsed = JSON.parse(result.stdout);
  if (Array.isArray(parsed)) return parsed[0];
  if (parsed && typeof parsed === "object" && typeof parsed.entryCount === "number") return parsed;
  return parsed && typeof parsed === "object" ? Object.values(parsed)[0] : parsed;
}

function digestFile(filename, algorithm, encoding) {
  return crypto.createHash(algorithm).update(fs.readFileSync(filename)).digest(encoding);
}

function assertCleanPackage(packed) {
  const budget = budgets[packed.name];
  if (!budget) throw new Error(`No package budget for ${packed.name}`);
  if (packed.entryCount >= budget.entries) throw new Error(`${packed.name} has ${packed.entryCount} entries`);
  if (packed.size > budget.packed) throw new Error(`${packed.name} has ${packed.size} packed bytes`);
  if (packed.unpackedSize > budget.unpacked) throw new Error(`${packed.name} has ${packed.unpackedSize} unpacked bytes`);
  for (const file of packed.files) {
    const normalized = file.path.split(path.sep).join("/");
    if (/(?:^|\/)(?:node_modules|\.git|\.cache|\.vite|\.cloudflare|\.wrangler|coverage)(?:\/|$)/.test(normalized)) {
      throw new Error(`${packed.name} contains excluded path ${normalized}`);
    }
    if (/^templates\/.*\/dist(?:\/|$)/.test(normalized)) {
      throw new Error(`${packed.name} contains template build output ${normalized}`);
    }
    if (file.size > 1_048_576) {
      throw new Error(`${packed.name} contains unallowlisted large asset ${normalized} (${file.size} bytes)`);
    }
  }
}

function recordCandidate(packed, destination) {
  assertCleanPackage(packed);
  const filename = path.join(destination, packed.filename);
  if (!fs.existsSync(filename)) throw new Error(`npm pack did not create ${filename}`);
  return {
    name: packed.name,
    version: packed.version,
    filename: packed.filename,
    entryCount: packed.entryCount,
    size: packed.size,
    unpackedSize: packed.unpackedSize,
    sha256: digestFile(filename, "sha256", "hex"),
    integrity: `sha512-${digestFile(filename, "sha512", "base64")}`,
    files: packed.files.map((file) => ({ path: file.path, size: file.size })),
  };
}

function createPackageManifest(name) {
  return {
    name,
    version: createVersion,
    description: "Scaffold a @pinkaphant/kolmo 3D physics game in one command (published directly from pinkAphant/Kolmo).",
    license: rootPkg.license || "MIT",
    type: "module",
    engines: rootPkg.engines || { node: ">=22" },
    bin: { "create-kolmo": "bin/kolmo.mjs" },
    files: ["bin", "templates", "LICENSE", "README.md"],
    publishConfig: { access: "public" },
    repository: rootPkg.repository,
    keywords: ["kolmo", "khr3", "react-three-fiber", "rapier", "ecctrl", "gamedev", "create"],
  };
}

function packCreatePackage(name, destination) {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-create-pkg-"));
  try {
    fs.mkdirSync(path.join(stageDir, "bin"), { recursive: true });
    for (const file of ["kolmo.mjs", "template-files.mjs"]) {
      fs.copyFileSync(path.join(repoRoot, "bin", file), path.join(stageDir, "bin", file));
    }
    copyTemplateTree(path.join(repoRoot, "templates"), path.join(stageDir, "templates"));
    for (const doc of ["LICENSE", "README.md"]) {
      const source = path.join(repoRoot, doc);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(stageDir, doc));
    }
    fs.writeFileSync(path.join(stageDir, "package.json"), `${JSON.stringify(createPackageManifest(name), null, 2)}\n`);
    return recordCandidate(packNpmPackage(stageDir, destination), destination);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function sourceCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function packAll(destination) {
  fs.mkdirSync(destination, { recursive: true });
  if (fs.readdirSync(destination).length > 0) throw new Error(`Pack directory must be empty: ${destination}`);
  const packages = [];
  if (!skipMain) packages.push(recordCandidate(packNpmPackage(repoRoot, destination), destination));
  packages.push(packCreatePackage("@pinkaphant/create-kolmo", destination));
  packages.push(packCreatePackage("create-kolmo", destination));
  const manifest = { sourceCommit: sourceCommit(), packages };
  fs.writeFileSync(path.join(destination, manifestFilename), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function verifyCandidates(destination) {
  const manifestPath = path.join(destination, manifestFilename);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const candidate of manifest.packages) {
    const filename = path.join(destination, candidate.filename);
    if (digestFile(filename, "sha256", "hex") !== candidate.sha256) {
      throw new Error(`Candidate SHA-256 mismatch: ${candidate.filename}`);
    }
    if (`sha512-${digestFile(filename, "sha512", "base64")}` !== candidate.integrity) {
      throw new Error(`Candidate SHA-512 mismatch: ${candidate.filename}`);
    }
  }
  return manifest;
}

function publishAllFromDir(destination) {
  const manifest = verifyCandidates(destination);
  for (const candidate of manifest.packages) {
    verifyCandidates(destination);
    console.log(`Publishing ${candidate.name}@${candidate.version} from ${candidate.filename} (${candidate.sha256})`);
    runPublish(candidate, path.join(destination, candidate.filename));
  }
}

const modeCount = [dryRun, packOnly, publishCandidates, directPublish].filter(Boolean).length;
if (modeCount !== 1) {
  console.error(
    "Usage: --dry-run | --publish | --pack-only --pack-dir <empty-dir> | --publish-candidates --pack-dir <dir>",
  );
  process.exit(1);
}
if ((packOnly || publishCandidates) && !packDirArg) {
  console.error("--pack-dir is required for candidate packing or publication");
  process.exit(1);
}

if (publishCandidates) {
  publishAllFromDir(path.resolve(packDirArg));
} else if (packOnly) {
  const destination = path.resolve(packDirArg);
  const manifest = packAll(destination);
  console.log(JSON.stringify(manifest.packages.map(({ files, ...candidate }) => candidate), null, 2));
} else if (directPublish) {
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-release-publish-"));
  try {
    packAll(destination);
    publishAllFromDir(destination);
  } finally {
    fs.rmSync(destination, { recursive: true, force: true });
  }
} else {
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-release-dry-run-"));
  try {
    const manifest = packAll(destination);
    console.log(JSON.stringify(manifest.packages.map(({ files, ...candidate }) => candidate), null, 2));
  } finally {
    fs.rmSync(destination, { recursive: true, force: true });
  }
}
