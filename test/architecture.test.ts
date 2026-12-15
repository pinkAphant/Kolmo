import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const repoRoot = path.resolve(import.meta.dirname, "..");
const srcRoot = path.join(repoRoot, "src");
const templatesRoot = path.join(repoRoot, "templates");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function* walkFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkFiles(full);
    else yield full;
  }
}

function findFilesMatch(root: string, pred: (relative: string) => boolean): string[] {
  const out: string[] = [];
  for (const file of walkFiles(root)) {
    const relative = path.relative(root, file).replace(/\\/g, "/");
    if (pred(relative)) out.push(file);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Invariant 1 — Single CAD Kernel: `src/cad/` is the sole `cad/` directory.
// ---------------------------------------------------------------------------

test("src/cad/ is the sole cad/ directory; no inner */cad/ folders", () => {
  const cadDir = path.join(srcRoot, "cad");
  assert.ok(fs.statSync(cadDir).isDirectory(), "src/cad/ must exist as a directory");

  const innerCad: string[] = [];
  function walkDirs(d: string): void {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        // Static docs emit the /api/cad route here, outside the source tree.
        if (full === path.join(repoRoot, "docs-out")) continue;
        if (entry.name === "cad" && full !== cadDir) innerCad.push(full);
        walkDirs(full);
      }
    }
  }
  walkDirs(repoRoot);
  assert.equal(
    innerCad.length,
    0,
    `disallowed inner cad/ directories (single CAD kernel in src/cad/ only): ${innerCad.join(", ")}`,
  );
});

// ---------------------------------------------------------------------------
// Invariant 2 — Headless Purity: zero runtime react / koota/react / @react-three/* /
// @dimforge/* imports and zero DOM globals (document, window, HTMLCanvasElement).
// ---------------------------------------------------------------------------

const HEADLESS_PURE_FILES = [
  "src/ecs/headless.ts",
  "src/ecs/landscape.ts",
  "src/world.ts",
  "src/worldRules.ts",
  "src/worldEdits.ts",
  "src/worldRecipe.ts",
  "src/ecs/traits.ts",
  "src/ecs/actions.ts",
];

const HEADLESS_PURE_DIRS = [
  "src/cad",
  "src/cars",
  "src/aircraft",
  "src/watercraft",
  "src/buildings",
  "src/firearms",
  "src/blades",
  "src/people",
  "src/screens",
  "src/water", // src/water/react.ts is explicitly excluded (owns React hooks)
];

const forbiddenModule = /^(?:react(?:\/|$)|koota\/react(?:\/|$)|@react-three\/|@dimforge\/)/;
const domNames = new Set(["document", "window", "HTMLCanvasElement"]);

function headlessPurityViolations(text: string): string[] {
  const problems = new Set<string>();
  const source = ts.createSourceFile("module.ts", text, ts.ScriptTarget.Latest, false);
  function checkModule(specifier?: ts.Expression) {
    if (specifier && ts.isStringLiteralLike(specifier) && forbiddenModule.test(specifier.text)) {
      problems.add("runtime import from " + specifier.text);
    }
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const names = clause?.namedBindings;
      const typesOnly = clause?.isTypeOnly || (!clause?.name && names && ts.isNamedImports(names) &&
        names.elements.length > 0 && names.elements.every(e => e.isTypeOnly));
      if (!typesOnly) checkModule(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
      const names = node.exportClause;
      if (!names || !ts.isNamedExports(names) || names.elements.some(e => !e.isTypeOnly)) checkModule(node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      checkModule(node.arguments[0]);
    } else if (ts.isIdentifier(node) && domNames.has(node.text)) {
      problems.add("DOM global " + node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...problems];
}

test("purity gate distinguishes syntax from architectural labels", () => {
  assert.deepEqual(headlessPurityViolations('import { type MeshProps } from "@react-three/fiber"; /window|sash/.test(name)'), []);
  assert.equal(headlessPurityViolations('import { useFrame } from "@react-three/fiber"; window.document').length, 3);
  assert.equal(headlessPurityViolations('require("@dimforge/rapier3d-compat")').length, 1);
});

test("headless-pure modules have zero react / r3f / rapier runtime imports and zero DOM globals", () => {
  const files: string[] = [];
  for (const rel of HEADLESS_PURE_FILES) {
    files.push(path.join(repoRoot, rel));
  }
  for (const rel of HEADLESS_PURE_DIRS) {
    const dir = path.join(repoRoot, rel);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of walkFiles(dir)) {
      const relative = path.relative(repoRoot, file).replace(/\\/g, "/");
      // Explicit exclusion: src/water/react.ts owns React hooks and is not headless-pure.
      if (relative === "src/water/react.ts") continue;
      files.push(file);
    }
  }

  const violations: Array<{ file: string; problems: string[] }> = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const problems = headlessPurityViolations(text);
    if (problems.length > 0) violations.push({ file: path.relative(repoRoot, file), problems });
  }

  assert.equal(
    violations.length,
    0,
    `headless-purity violations found:\n${violations
      .map((v) => `  ${v.file}: ${v.problems.join("; ")}`)
      .join("\n")}`,
  );
});
// ---------------------------------------------------------------------------
// Invariant 3 — No Module Shadowing: never pair src/<name>.ts with src/<name>/index.ts.
// ---------------------------------------------------------------------------

test("no src/<name>.ts file is shadowed by a same-named src/<name>/ directory", () => {
  const shadows: string[] = [];
  for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".ts")) continue;
    const base = entry.name.replace(/\.ts$/, "");
    const dirPath = path.join(srcRoot, base);
    try {
      if (fs.statSync(dirPath).isDirectory()) {
        shadows.push(`src/${entry.name} <-> src/${base}/`);
      }
    } catch {
      // No same-named directory; fine.
    }
  }
  assert.equal(
    shadows.length,
    0,
    `module shadowing pairs banned: ${shadows.join("; ")}`,
  );
});

// ---------------------------------------------------------------------------
// Invariant 4 — Clean Templates & Tree:
// zero .DS_Store, zero templates/*/package-lock.json, zero templates/**/*.test.*
// ---------------------------------------------------------------------------

test("template overrides agree with direct dependency specs so npm install accepts fresh projects", () => {
  for (const file of findFilesMatch(templatesRoot, (relative) => /^[^/]+\/package\.json$/.test(relative))) {
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    const direct = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const [name, override] of Object.entries(manifest.overrides ?? {})) {
      if (!Object.hasOwn(direct, name)) continue;
      assert.ok(
        override === direct[name] || override === `$${name}`,
        `${path.relative(repoRoot, file)} overrides ${name}@${direct[name]} with ${override} (EOVERRIDE)`,
      );
    }
  }
});

test("clean tree: zero .DS_Store, zero templates/*/package-lock.json, zero templates/**/*.test.*", () => {
  const dsStore = findFilesMatch(repoRoot, (relative) => relative.endsWith(".DS_Store"));
  assert.equal(
    dsStore.length,
    0,
    `.DS_Store files are banned: ${dsStore.map((f) => path.relative(repoRoot, f)).join(", ")}`,
  );

  const lockfiles = findFilesMatch(templatesRoot, (relative) =>
    relative.endsWith("package-lock.json"),
  );
  assert.equal(
    lockfiles.length,
    0,
    `templates/*/package-lock.json is banned: ${lockfiles.map((f) => path.relative(repoRoot, f)).join(", ")}`,
  );

  const templateTests = findFilesMatch(templatesRoot, (relative) => /\.test\.(ts|tsx|js|mjs)$/.test(relative));
  assert.equal(
    templateTests.length,
    0,
    `templates/**/*.test.* is banned: ${templateTests.map((f) => path.relative(repoRoot, f)).join(", ")}`,
  );
});


test("vehicle beams use the shared CAD light in the compiler and runtime", () => {
  for (const file of ["Vehicle.tsx", "cars/garage/parts/frontClip.ts"]) {
    const source = fs.readFileSync(path.join(srcRoot, file), "utf8");
    assert.match(source, /\bmakeHeadlight\(/);
    assert.doesNotMatch(source, /new (?:THREE\.)?SpotLight\(/);
  }
});

test("asset encoding, raw import, mesh merging and Bayer tables have single owners", () => {
  for (const file of walkFiles(srcRoot)) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = fs.readFileSync(file, "utf8");
    const name = path.relative(srcRoot, file).replaceAll("\\", "/");
    assert.doesNotMatch(source, /(?:exporters\/GLTFExporter|new GLTFExporter\()/, name);
    if (name !== "cad/glb.ts") assert.doesNotMatch(source, /loaders\/GLTFLoader/, name);
    if (name !== "cad/finalize.ts") assert.doesNotMatch(source, /\bmergeGeometries\(/, name);
    if (name !== "cad/materials.ts") assert.doesNotMatch(source, /\bconst BAYER_4X4\b/, name);
  }
  for (const name of ["aircraft/glbExporter", "cars/garage/rigBundle", "buildings/houseExporter", "people/skeleton"]) {
    const source = fs.readFileSync(path.join(srcRoot, name + ".ts"), "utf8");
    assert.match(source, /collectCanonicalSockets\(/, name);
    if (name !== "people/skeleton") assert.match(source, /decodeMotion\(/, name);
    if (/^(aircraft|cars)/.test(name)) assert.match(source, /prepareVehicleRig\(/, name);
  }
  const vehicle = fs.readFileSync(path.join(srcRoot, "Vehicle.tsx"), "utf8");
  assert.match(vehicle, /<KhrCollider\b/);
  assert.doesNotMatch(vehicle, /renderStockRapierCollider|panShare|upperShare|setAdditionalMassProperties/);
});

test("driving templates start in the cockpit and delegate terrain and camera ownership", () => {
  for (const template of ["road", "dust", "longline", "demolition"]) {
    const folder = path.join(templatesRoot, template, "src");
    const app = fs.readFileSync(path.join(folder, "App.tsx"), "utf8");
    assert.match(app, /<Actor\b[^>]*\bview="fps"/, template);
    assert.match(app, /\b(?:compileCircuit|compileSeededWorld|compileTerrainTile)\(/, template);
    for (const file of walkFiles(folder)) {
      if (!/\.tsx?$/.test(file)) continue;
      assert.doesNotMatch(fs.readFileSync(file, "utf8"),
        /\b(?:makeTerrain|roadFromPoints|sampleRapierHeightfieldFromFn|syncPostStepRigPose|useBeforePhysicsStep)\s*\(/, file);
    }
  }
});
