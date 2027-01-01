import assert from "node:assert/strict";
import test from "node:test";
import { ARCHETYPE_CATALOG, resolveAssetRecipe, toWorkshopRecipe, compileAssetRecipe, exportAssetGlb, readAssetInput } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { execFileSync } from "node:child_process";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

test("the CLI and minimal recipes resolve the same entire catalog",()=>{
    const names = execFileSync(process.execPath,["bin/kolmo.mjs","archetypes"],{encoding:"utf8"}).trim().split("\n");
    assert.deepEqual(names,ARCHETYPE_CATALOG.map(e=>e.key));
    for (const entry of ARCHETYPE_CATALOG) {
        const recipe = {archetype:entry.key};
        const resolved = resolveAssetRecipe(recipe);
        assert.equal(resolved.kind,entry.kind);
        if (resolved.kind==="workshop") assert.deepEqual(toWorkshopRecipe(resolved.document),recipe);
        else assert.equal(resolved.archetype,entry.key);
    }
});
test("maker edits, authoring units and dependencies survive a compact recipe and exported GLB", async t=>{
    const source = {archetype:"aircraft/prop-plane",parameters:{lengthM:{value:600,unit:"cm"},spanM:"lengthM * 1.5"},
        extras:{artist:"Nat"},reference:{name:"original.glb",scale:1,yaw:0,offset:[0,0,0]}};
    const compact=toWorkshopRecipe(resolveAssetRecipe(source).document);
    assert.deepEqual(compact,source);
    const reopened = readAssetInput((await exportAssetGlb(compact)).buffer);
    assert.deepEqual(toWorkshopRecipe(reopened.document),source);
    compact.parameters.lengthM.value=640;
    const built=compileAssetRecipe(compact);
    t.after(()=>disposeKhrBundle(built.bundle));
    assert.ok(Math.abs(built.document.parameters.spanM-9.6)<1e-9);
});
