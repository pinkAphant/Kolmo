import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SRC_ROOT = path.join(REPO_ROOT, "src");

function walkFiles(dir: string, out: string[] = []): string[] {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
            walkFiles(full, out);
        } else {
            out.push(full);
        }
    }
    return out;
}

function walkDirs(dir: string, out: string[] = []): string[] {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
        const full = path.join(dir, entry.name);
        out.push(full);
        walkDirs(full, out);
    }
    return out;
}

test("architecture gate 1: single src/cad kernel, zero inner */cad/ subdirs, zero file/dir shadowing", () => {
    const cadDirs = walkDirs(SRC_ROOT)
        .filter((d) => path.basename(d) === "cad")
        .map((d) => path.relative(REPO_ROOT, d));
    assert.deepEqual(cadDirs, ["src/cad"], `only src/cad may exist; found extra cad dirs: ${cadDirs.join(", ")}`);

    // Ensure no src/<name>.ts is shadowed by src/<name>/index.ts
    for (const entry of fs.readdirSync(SRC_ROOT, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) continue;
        const stem = entry.name.replace(/\.(ts|tsx)$/, "");
        const shadowDir = path.join(SRC_ROOT, stem);
        assert.equal(
            fs.existsSync(shadowDir) && fs.statSync(shadowDir).isDirectory(),
            false,
            `src/${entry.name} is shadowed by directory src/${stem}/`,
        );
    }
    // Ensure no hidden *cadKernel* sub-kernels or private R3F subscriber-splicing hacks exist outside src/cad
    for (const f of walkFiles(SRC_ROOT)) {
        const rel = path.relative(REPO_ROOT, f);
        assert.equal(
            !rel.startsWith(`src${path.sep}cad${path.sep}`) && /cadKernel/i.test(path.basename(f)),
            false,
            `private CAD sub-kernel found outside src/cad: ${rel}`,
        );
        if (/\.(ts|tsx)$/.test(f)) {
            const src = fs.readFileSync(f, "utf8");
            assert.equal(
                src.includes("internal?.subscribers") || src.includes("internal.subscribers"),
                false,
                `private R3F subscribers array mutation found in ${rel}`,
            );
        }
    }
});

test("architecture gate 2: headless CAD, compilers, and ecs/headless have zero React, R3F, Rapier, or DOM leaks", () => {
    const headlessRoots = [
        "src/cad",
        "src/screens",
        "src/cars",
        "src/aircraft",
        "src/watercraft",
        "src/buildings",
        "src/firearms",
        "src/blades",
        "src/people",
        "src/water",
    ];
    const headlessFiles = [
        path.join(REPO_ROOT, "src/ecs/traits.ts"),
        path.join(REPO_ROOT, "src/ecs/actions.ts"),
        path.join(REPO_ROOT, "src/ecs/headless.ts"),
        ...headlessRoots.flatMap((rel) => walkFiles(path.join(REPO_ROOT, rel))),
    ].filter((f) => /\.(ts|tsx)$/.test(f) && path.relative(REPO_ROOT, f) !== path.join("src", "water", "react.ts"));

    const forbiddenImport = /^\s*import\s+(?!type\b)[^;]+?from\s+["'](?:react|react-dom|koota\/react|@react-three\/[^"']+|@dimforge\/[^"']+)["']/m;
    const forbiddenDomGlobal = /\b(?:document\.createElement|window\.addEventListener|localStorage\.|indexedDB\.)/;

    const violations: string[] = [];
    for (const file of headlessFiles) {
        const rel = path.relative(REPO_ROOT, file);
        const src = fs.readFileSync(file, "utf8");
        if (forbiddenImport.test(src)) {
            violations.push(`${rel}: forbidden runtime React/R3F/Rapier import in headless module`);
        }
        if (forbiddenDomGlobal.test(src)) {
            violations.push(`${rel}: forbidden browser DOM/storage global in headless module`);
        }
    }
    assert.deepEqual(violations, [], violations.join("\n"));
});

test("architecture gate 3: zero primitive box-slop in CAD compilers", () => {
    const screensSrc = fs.readFileSync(path.join(REPO_ROOT, "src/screens/compiler.ts"), "utf8");
    assert.equal(screensSrc.includes("boxPart("), false, "src/screens/compiler.ts must not call boxPart()");

    const strictCadDirs = ["src/screens", "src/firearms", "src/blades", "src/aircraft", "src/people", "src/watercraft"];
    const boxGeoViolations: string[] = [];
    for (const relDir of strictCadDirs) {
        for (const file of walkFiles(path.join(REPO_ROOT, relDir))) {
            if (!file.endsWith(".ts")) continue;
            const src = fs.readFileSync(file, "utf8");
            if (/\bnew\s+THREE\.BoxGeometry\s*\(/.test(src)) {
                boxGeoViolations.push(path.relative(REPO_ROOT, file));
            }
        }
    }
    assert.deepEqual(boxGeoViolations, [], `raw THREE.BoxGeometry found in CAD compilers: ${boxGeoViolations.join(", ")}`);
});

test("architecture gate 4: zero real-world trademarks or named brands across repo", () => {
    const brandRegex =
        /\b(?:dreamcast|ps2|psx|playstation|gameboy|nokia|nintendo|sega|polybius|pubg|minecraft|roblox|garry'?s\s+mod|beige-bugatti|ae86-coupe|baja-raptor|jetski|mp5-roller|mac-ingram|thompson-1928|mixamorig)\b/i;

    const targets = [
        ...walkFiles(path.join(REPO_ROOT, "src")),
        ...walkFiles(path.join(REPO_ROOT, "templates")),
        ...walkFiles(path.join(REPO_ROOT, "site")),
        path.join(REPO_ROOT, "package.json"),
        path.join(REPO_ROOT, "README.md"),
    ].filter((f) => /\.(ts|tsx|js|mjs|json|md)$/.test(f));

    const hits: string[] = [];
    for (const file of targets) {
        const src = fs.readFileSync(file, "utf8");
        const m = src.match(brandRegex);
        if (m) {
            hits.push(`${path.relative(REPO_ROOT, file)} -> "${m[0]}"`);
        }
    }
    assert.deepEqual(hits, [], `real-world brand tokens found:\n${hits.join("\n")}`);
});

test("architecture gate 5: zero .DS_Store, template lockfiles/tests, and clean npm pack footprint (<400 entries)", () => {
    const allRepoFiles = [
        ...walkFiles(path.join(REPO_ROOT, "src")),
        ...walkFiles(path.join(REPO_ROOT, "templates")),
        ...walkFiles(path.join(REPO_ROOT, "bin")),
    ];
    for (const f of allRepoFiles) {
        const base = path.basename(f);
        const rel = path.relative(REPO_ROOT, f);
        assert.notEqual(base, ".DS_Store", `stray .DS_Store at ${rel}`);
        if (rel.startsWith(`templates${path.sep}`)) {
            assert.notEqual(base, "package-lock.json", `stray template lockfile at ${rel}`);
            assert.equal(/\.test\.(ts|tsx|js|mjs)$/.test(base), false, `stray template unit test at ${rel}`);
        }
    }
    assert.equal(fs.existsSync(path.join(REPO_ROOT, ".DS_Store")), false, "stray root .DS_Store");

    const pack = spawnSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(pack.status, 0, pack.stderr);
    const raw = JSON.parse(pack.stdout);
    const parsed = Array.isArray(raw)
        ? raw[0]
        : typeof raw?.entryCount === "number"
          ? raw
          : (Object.values(raw)[0] as { entryCount: number });
    assert.ok(parsed.entryCount < 400, `expected lean tarball (<400 entries), got ${parsed.entryCount}`);
});

test("architecture gate 6: zero duplicate CAD primitives, GLB packers, or dead sim solvers outside src/cad/", () => {
    const bannedDeadFiles = [
        "bun.lock",
        "worker",
        "src/kolmo",
        "src/authoring.ts",
        "src/aircraft/cadLoft.ts",
        "src/aircraft/craftOps.ts",
        "src/firearms/simSolver.ts",
        "src/blades/combat.ts",
        "src/armory",
        "src/melee",
        "src/water-react.ts",
        "plans",
    ];
    for (const rel of bannedDeadFiles) {
        assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `banned dead/duplicate file exists: ${rel}`);
    }

    const cadPrimitiveDef =
        /\b(?:class\s+SpatialVertexIndex|function\s+(?:buildQuadShellMesh|evaluateNaca4|attachRgb555CadShader|qMm)|const\s+qMm\b)/;
    const glbPackerDef =
        /\b(?:function\s+(?:bakeFlatNormalsForExport|sanitizeGeometryForFlatGlbExport|patchGlbJsonChunk|buildKhrSpecsForVehicle|sanitizeShaderMaterials|validateLoadedVehicleContract)|interface\s+GltfRootJson)\b/;

    const violations: string[] = [];
    for (const file of walkFiles(SRC_ROOT)) {
        if (!/\.(ts|tsx)$/.test(file)) continue;
        const rel = path.relative(REPO_ROOT, file);
        if (rel.startsWith(`src${path.sep}cad${path.sep}`)) continue;
        const src = fs.readFileSync(file, "utf8");
        const cadHit = src.match(cadPrimitiveDef);
        if (cadHit) violations.push(`${rel}: duplicate CAD primitive definition "${cadHit[0]}" outside src/cad/`);
        const glbHit = src.match(glbPackerDef);
        if (glbHit) violations.push(`${rel}: duplicate GLB export/normal packer "${glbHit[0]}" outside src/cad/`);
        if (/\b0x46546c67\b/i.test(src)) {
            violations.push(`${rel}: raw GLB magic literal 0x46546c67 outside src/cad/ (use @khr3/core GLB_MAGIC / parseGlbJson)`);
        }
        if (rel !== `src${path.sep}gate.ts` && !rel.startsWith(`src${path.sep}replay${path.sep}`)) {
            if (/\bnew\s+GLTFExporter\s*\(/.test(src)) {
                violations.push(`${rel}: raw GLTFExporter() outside src/cad/ or src/gate.ts`);
            }
        }
    }
    assert.deepEqual(violations, [], violations.join("\n"));
});

test("architecture gate 7: strict src/ file casing (PascalCase.tsx, camelCase.ts, zero kebab-case) and zero @khr3/body references", () => {
    for (const entry of fs.readdirSync(SRC_ROOT, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (entry.name.endsWith(".tsx")) {
            assert.match(
                entry.name,
                /^[A-Z][A-Za-z0-9]*\.tsx$/,
                `src/${entry.name}: root React components in src/ must use PascalCase.tsx`,
            );
        } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
            assert.equal(
                entry.name.includes("-"),
                false,
                `src/${entry.name}: root TypeScript modules in src/ must use camelCase.ts (zero kebab-case)`,
            );
        }
    }

    for (const file of walkFiles(SRC_ROOT)) {
        if (!/\.(ts|tsx)$/.test(file)) continue;
        const src = fs.readFileSync(file, "utf8");
        assert.equal(
            src.includes("@khr3/body"),
            false,
            `${path.relative(REPO_ROOT, file)}: must not reference archived @khr3/body package`,
        );
    }
});
