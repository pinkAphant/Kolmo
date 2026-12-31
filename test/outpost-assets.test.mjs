import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseGlbJson } from "@khr3/core/glb";

test("all outpost props referenced by Wildy have renderable source assets", () => {
    const source = readFileSync(new URL("../site/src/Outposts.tsx", import.meta.url), "utf8");
    const ids = Array.from(source.matchAll(/<Salvaged id="([^"]+)"/g), match => match[1]);
    assert.ok(ids.length >= 12);
    for (const id of ids) {
        const glb = readFileSync(new URL("../site/public/cubicwave/" + id + ".glb", import.meta.url));
        const { nodes, meshes } = parseGlbJson(glb);
        assert.ok(nodes.some(n => meshes[n.mesh]?.primitives?.length), id);
    }
});
