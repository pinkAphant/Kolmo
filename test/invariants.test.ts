import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(ROOT, "src");

function collectSourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...collectSourceFiles(full));
        } else if (entry.isFile() && /\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
            out.push(full);
        }
    }
    return out;
}

test("Kolmo invariants: zero workbenches, zero legacy physics/decal/fog patterns, zero wobble wrappers", () => {
    assert.equal(fs.existsSync(path.join(SRC_DIR, "workbenches")), false, "src/workbenches must not exist");

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
        exports: Record<string, unknown>;
    };
    for (const key of Object.keys(pkg.exports)) {
        assert.equal(
            /workbenches|garage|armory|marina|flight|house|melee|body/.test(key),
            false,
            `unexpected workbench export in package.json: ${key}`,
        );
    }

    const srcFiles = collectSourceFiles(SRC_DIR);
    assert.ok(srcFiles.length > 0, "expected source files under src/");

    for (const file of srcFiles) {
        const rel = path.relative(ROOT, file);
        const text = fs.readFileSync(file, "utf8");
        assert.equal(/\b(useBeforePhysicsStep|useAfterPhysicsStep)\b/.test(text), false, `${rel}: forbidden step hook`);
        assert.equal(/\bDecalGeometry\b/.test(text), false, `${rel}: forbidden DecalGeometry`);
        assert.equal(/<fog\b|\bTHREE\.Fog(Exp2)?\b/.test(text), false, `${rel}: forbidden scene fog`);
        assert.equal(/\bpartRigidBodyProps\b/.test(text), false, `${rel}: forbidden partRigidBodyProps wobble wrapper`);
    }
});

test("Kolmo invariants: zero console brand names in src/, AGENTS.md, SKILL.md, README.md", () => {
    const brandPattern = /\b(Dreamcast|Nintendo|PlayStation|Xbox|Sega|N64|PS1|PS2|GameCube)\b/i;
    const targets = [
        ...collectSourceFiles(SRC_DIR),
        path.join(ROOT, "AGENTS.md"),
        path.join(ROOT, "SKILL.md"),
        path.join(ROOT, "README.md"),
    ];
    for (const file of targets) {
        const rel = path.relative(ROOT, file);
        const text = fs.readFileSync(file, "utf8");
        assert.equal(brandPattern.test(text), false, `${rel}: forbidden console brand name`);
    }
});
