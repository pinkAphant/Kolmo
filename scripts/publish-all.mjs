#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const isWin = process.platform === "win32";
const args = process.argv.slice(2);
const packOnly = args.includes("--pack-only");
const publishCandidates = args.includes("--publish-candidates");
const directPublish = args.includes("--publish");
const checkOnly = args.includes("--check");
const supportedFlags = new Set(["--check", "--pack-only", "--publish-candidates", "--publish", "--pack-dir"]);
for (const arg of args) {
  if (arg.startsWith("-") && !supportedFlags.has(arg)) throw new Error(`Unsupported option: ${arg}`);
}
const packDirArg = args.includes("--pack-dir") ? args[args.indexOf("--pack-dir") + 1] : undefined;
const manifestFilename = "release-candidates.json";

const packageName = "@pinkaphant/kolmo";
const budget = { entries: 500, packed: 16_777_216, unpacked: 50_331_648 };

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
  const output = destination ? ["--pack-destination", destination] : ["--dry-run"];
  const invocation = npmArgs(["pack", "--ignore-scripts", "--json", ...output]);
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
  if (packed.name !== packageName) throw new Error(`Unexpected package: ${packed.name}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const paths = new Set(packed.files.map(file => file.path));
  function checkTargets(target) {
    if (typeof target === "string") {
      if (!paths.has(target.replace(/^\.\//, ""))) throw new Error(`Missing package target: ${target}`);
    } else {
      Object.values(target).forEach(checkTargets);
    }
  }
  checkTargets([manifest.main, manifest.types, manifest.exports, manifest.bin]);
  if (packed.entryCount >= budget.entries) throw new Error(`${packed.name} has ${packed.entryCount} entries`);
  if (packed.size > budget.packed) throw new Error(`${packed.name} has ${packed.size} packed bytes`);
  if (packed.unpackedSize > budget.unpacked) throw new Error(`${packed.name} has ${packed.unpackedSize} unpacked bytes`);
  for (const file of packed.files) {
    const normalized = file.path.split(path.sep).join("/");
    if (/(?:^|\/)(?:node_modules|\.git|\.cache|\.vite|\.cloudflare|\.wrangler|coverage)(?:\/|$)/.test(normalized)) {
      throw new Error(`${packed.name} contains excluded path ${normalized}`);
    }
    if (normalized.startsWith("templates/")) throw new Error(`Unexpected template: ${normalized}`);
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

function sourceCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function packAll(destination) {
  fs.mkdirSync(destination, { recursive: true });
  if (fs.readdirSync(destination).length > 0) throw new Error(`Pack directory must be empty: ${destination}`);
  const packages = [recordCandidate(packNpmPackage(repoRoot, destination), destination)];
  const manifest = { sourceCommit: sourceCommit(), packages };
  fs.writeFileSync(path.join(destination, manifestFilename), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function verifyCandidates(destination) {
  const manifestPath = path.join(destination, manifestFilename);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.packages.length !== 1 || manifest.packages[0].name !== packageName) {
    throw new Error(`Expected a single release candidate for ${packageName}`);
  }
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
    console.log(`Publishing ${candidate.name}@${candidate.version} from ${candidate.filename} (${candidate.sha256})`);
    runPublish(candidate, path.join(destination, candidate.filename));
  }
}

const modeCount = [checkOnly, packOnly, publishCandidates, directPublish].filter(Boolean).length;
if (modeCount !== 1) {
  console.error(
    "Usage: --check | --publish | --pack-only --pack-dir <empty-dir> | --publish-candidates --pack-dir <dir>",
  );
  process.exit(1);
}
if ((packOnly || publishCandidates) && !packDirArg) {
  console.error("--pack-dir is required for candidate packing or publication");
  process.exit(1);
}

if (checkOnly) {
  const packed = packNpmPackage(repoRoot);
  assertCleanPackage(packed);
  console.log(`${packed.name}@${packed.version} — ${packed.entryCount} files, ${packed.size} bytes packed, ${packed.unpackedSize} bytes unpacked`);
} else if (publishCandidates) {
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
}
