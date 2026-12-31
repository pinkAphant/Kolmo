import assert from "node:assert/strict";
import test from "node:test";
import { compileAssetRecipe, exportAssetGlb, readAssetSource, resolveAssetRecipe } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { packJsonToGlb } from "@khr3/core/glb";
import { ROVER_KIT_SCHEMA_YAML } from "@pinkaphant/kolmo/cad";

test("schema defaults, authored units and native graph survive a stale schema and GLB", async t => {
    const kit = resolveAssetRecipe(ROVER_KIT_SCHEMA_YAML);
    assert.equal(kit.archetype, "scout");
    const built = compileAssetRecipe('archetype: scout\nwheel: {value: 30, unit: cm}\ntrack: wheelR * 4', ROVER_KIT_SCHEMA_YAML);
    t.after(() => disposeKhrBundle(built.bundle));
    const doc = built.document;
    assert.equal(built.compiled.siValues.track, 1.2);
    assert.equal(doc.params.find(p=>p.id==="wheelR").displayUnit, "cm");
    assert.deepEqual(resolveAssetRecipe(JSON.stringify(doc), "invalid schema").document, JSON.parse(JSON.stringify(doc)));
    const reopened = readAssetSource((await exportAssetGlb(doc)).buffer);
    assert.deepEqual(JSON.parse(JSON.stringify(reopened.document)), JSON.parse(JSON.stringify(doc)));
    const next = compileAssetRecipe(reopened.document);
    t.after(() => disposeKhrBundle(next.bundle));
    assert.deepEqual(next.bundle.socketPoses, built.bundle.socketPoses);
    assert.deepEqual(next.compiled.joints, built.compiled.joints);
    assert.equal(next.compiled.joints.length, 1);
});
test("alias parameters, mixed unit Workshop expressions, and reference GLB stay distinct", async () => {
    const alias = resolveAssetRecipe("archetype: car\nparameters:\n  bodyWidth: {value: 185, unit: cm}");
    assert.equal(alias.document.params[0].default, 1.85);
    const doc = resolveAssetRecipe("archetype: screens/flat-monitor\nparameters:\n  widthM: {value: 70, unit: cm}\n  heightM: widthM / 2").document;
    assert.equal(doc.parameters.heightM, .35);
    const bytes = await exportAssetGlb(doc);
    assert.deepEqual(JSON.parse(JSON.stringify(readAssetSource(bytes.buffer).document)), doc);
    assert.equal(readAssetSource(packJsonToGlb({asset:{version:"2.0"}, scenes:[{}]})).kind, "reference");
    assert.throws(()=>resolveAssetRecipe("junk: 3"), /Expected an asset/);
    assert.throws(()=>resolveAssetRecipe({archetype:"car", params:{}, parameters:{}}), /only one/);
});

test("Gate preserves ecctrl config, SI wheel dimensions, slip curves and all original bytes", async t => {
    const { admitGameAsset } = await import("@pinkaphant/kolmo/gate");
    const { patchGlbJsonChunk } = await import("@khr3/core/glb");
    const input = {archetype:"parametric_car"};
    const built = compileAssetRecipe(input);
    t.after(()=>disposeKhrBundle(built.bundle));
    assert.equal(built.bundle.tune.engineHorsepower, 240);
    const curve = {points:[{x:0,y:0},{x:.12,y:1},{x:1,y:.7}],samples:80};
    const file = patchGlbJsonChunk(await exportAssetGlb(input), json=>{
        for (const node of json.nodes) {
            const w = node.extras?.ecctrl;
            if (!w?.rayShapeR) continue;
            for (const k of ["radius","width","travel","drive","steer","brake"]) delete w[k];
            Object.assign(w,{lngSlipRatioCurveData:curve,driveTorqueWeight:0,brakeWheel:false});
        }
    });
    const snapshot = file.slice(0);
    const {bundle,glb,kind} = await admitGameAsset(file);
    t.after(()=>disposeKhrBundle(bundle));
    assert.equal(kind,"vehicle");
    assert.deepEqual(glb,snapshot);
    assert.equal(bundle.tune.engineMaxRPM,6500);
    assert.equal(bundle.wheels.length,4);
    for (const wheel of bundle.wheels) {
        const before = built.bundle.wheels.find(w=>w.nodeName===wheel.nodeName);
        assert.equal(wheel.width,before.width);
        assert.equal(wheel.drive,before.drive);
        assert.equal(wheel.steer,before.steer);
        assert.equal(wheel.brake,false);
        assert.equal(wheel.driveTorqueWeight,0);
        assert.deepEqual(wheel.lngSlipRatioCurveData,curve);
    }
});

test("content selects the adapter and legacy GLB snapshots retain free overrides and live dependencies", async t => {
    const {readAssetInput, compileAssetRevision, exportAssetRevision} = await import("@pinkaphant/kolmo");
    const encode = text => new TextEncoder().encode(text).buffer;
    const workshop = readAssetInput(encode("archetype: screens/flat-monitor\nparameters: {widthM: 0.74}"), ROVER_KIT_SCHEMA_YAML);
    assert.equal(workshop.kind, "workshop");
    const kit = readAssetInput(encode("archetype: scout\ntrack: wheelR * 4"), ROVER_KIT_SCHEMA_YAML);
    const legacy = packJsonToGlb({asset:{version:"2.0"}, scenes:[{extras:{khrCad:{
        document: kit.document, values:{wheelR:300,track:999},
    }}}]});
    const source = readAssetInput(legacy);
    const built = compileAssetRevision(source);
    t.after(() => disposeKhrBundle(built.bundle));
    assert.equal(built.compiled.siValues.track,1.2);
    const reopened = readAssetInput((await exportAssetRevision(source)).buffer);
    assert.deepEqual(JSON.parse(JSON.stringify(reopened.document)),JSON.parse(JSON.stringify(source.document)));
});
