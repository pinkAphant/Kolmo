import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { copyTemplateTree } from "../bin/template-files.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const templateNames = ["demolition", "dust", "longline", "road", "tugline"];
const forbiddenPath = /(?:^|\/)(?:node_modules|coverage|\.git|\.cache|\.vite|\.wrangler)(?:\/|$)/;
const forbiddenTemplateBuildPath = /^templates\/.*\/dist(?:\/|$)/;

interface PackedTarball {
  readonly filename: string;
  readonly entryCount: number;
  readonly size: number;
  readonly unpackedSize: number;
  readonly files: ReadonlyArray<{ readonly path: string; readonly size: number }>;
}

function packDryRun(): PackedTarball {
  const result = spawnSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  const raw = JSON.parse(result.stdout);
  if (Array.isArray(raw)) return raw[0] as PackedTarball;
  if (raw && typeof raw === "object" && typeof raw.entryCount === "number") return raw as PackedTarball;
  return Object.values(raw)[0] as PackedTarball;
}

test("root package stays within entry and byte budgets and retains every template", () => {
  const packed = packDryRun();
  assert.ok(packed.entryCount < 500, `entry count: ${packed.entryCount}`);
  assert.ok(packed.size <= 16_777_216, `packed bytes: ${packed.size}`);
  assert.ok(packed.unpackedSize <= 50_331_648, `unpacked bytes: ${packed.unpackedSize}`);
  assert.equal(fs.existsSync(path.join(repoRoot, packed.filename)), false, "dry run must not leave a tarball");
  for (const file of packed.files) {
    assert.doesNotMatch(file.path, forbiddenPath, file.path);
    assert.doesNotMatch(file.path, forbiddenTemplateBuildPath, file.path);
    assert.ok(file.size <= 1_048_576, `unallowlisted large asset: ${file.path} (${file.size} bytes)`);
  }
  const paths = new Set<string>(packed.files.map((file) => file.path));
  for (const template of templateNames) {
    assert.ok(paths.has(`templates/${template}/package.json`), template);
    assert.ok(paths.has(`templates/${template}/tsconfig.json`), `${template} tsconfig`);
    assert.ok([...paths].some((file) => file.startsWith(`templates/${template}/src/`)), `${template} source`);
  }
});

test("source-checkout template copies exclude dependencies and build output", () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-template-filter-"));
  try {
    const source = path.join(temporary, "source");
    const destination = path.join(temporary, "destination");
    fs.mkdirSync(path.join(source, "src"), { recursive: true });
    fs.mkdirSync(path.join(source, "node_modules", "dependency"), { recursive: true });
    fs.mkdirSync(path.join(source, "dist"), { recursive: true });
    fs.writeFileSync(path.join(source, "package.json"), '{"name":"fixture"}\n');
    fs.writeFileSync(path.join(source, "tsconfig.json"), "{}\n");
    fs.writeFileSync(path.join(source, "src", "main.ts"), "export {};\n");
    fs.writeFileSync(path.join(source, "node_modules", "dependency", "index.js"), "excluded\n");
    fs.writeFileSync(path.join(source, "dist", "main.js"), "excluded\n");
    fs.writeFileSync(path.join(source, "debug.log"), "excluded\n");
    copyTemplateTree(source, destination);
    assert.ok(fs.existsSync(path.join(destination, "package.json")));
    assert.ok(fs.existsSync(path.join(destination, "tsconfig.json")));
    assert.ok(fs.existsSync(path.join(destination, "src", "main.ts")));
    assert.equal(fs.existsSync(path.join(destination, "node_modules")), false);
    assert.equal(fs.existsSync(path.join(destination, "dist")), false);
    assert.equal(fs.existsSync(path.join(destination, "debug.log")), false);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
