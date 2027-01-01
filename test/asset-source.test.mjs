import assert from "node:assert/strict";
import test from "node:test";
import { compileAssetRecipe, exportAssetGlb, readAssetSource, resolveAssetRecipe } from "@pinkaphant/kolmo";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { packJsonToGlb } from "@khr3/core/glb";
import { ROVER_KIT_SCHEMA_YAML } from "@pinkaphant/kolmo/cad";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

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
    const height = doc.params.find(p => p.id === "heightM");
    assert.equal(height.default, .35);
    assert.equal(height.expression, "widthM / 2");
    assert.equal(doc.params.find(p => p.id === "widthM").displayUnit, "cm");
    const bytes = await exportAssetGlb(doc);
    assert.deepEqual(JSON.parse(JSON.stringify(readAssetSource(bytes.buffer).document)), JSON.parse(JSON.stringify(doc)));
    assert.equal(readAssetSource(packJsonToGlb({asset:{version:"2.0"}, scenes:[{}]})).kind, "reference");
    assert.throws(()=>resolveAssetRecipe("junk: 3"), /Expected an asset/);
    assert.throws(()=>resolveAssetRecipe({archetype:"car", params:{}, parameters:{}}), /only one/);
});

test("Gate preserves ecctrl config, SI wheel dimensions, slip curves and all original bytes", async t => {
    const { admitAsset } = await import("@pinkaphant/kolmo/gate");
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
    const {bundle,glb,kind} = await admitAsset(file);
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
    const workshop = readAssetInput(encode("archetype: aircraft/prop-plane\nparameters: {lengthM: 6}"), ROVER_KIT_SCHEMA_YAML);
    assert.equal(workshop.kind, "workshop");
    const catalog = readAssetInput(encode("archetype: screens/flat-monitor\nparameters: {widthM: 0.74}"), ROVER_KIT_SCHEMA_YAML);
    assert.equal(catalog.kind, "cad");
    assert.equal(catalog.document.params.find(p => p.id === "widthM").default, .74);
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

test("custom CAD source survives GLB while the edited drawing remains authoritative", async () => {
    const {exportAssetRevision} = await import("@pinkaphant/kolmo");
    const {applyCadRecipeParams} = await import("@khr3/cad/declarative");
    const recipe = "# retain this comment\narchetype: scout\nwheel: 300\ntrack: wheelR * 4";
    const revision = resolveAssetRecipe(recipe, ROVER_KIT_SCHEMA_YAML);
    const doc = revision.document;
    const edited = {...doc, params:applyCadRecipeParams(doc.params,{wheelR:350},doc.units)};
    const bytes = await exportAssetRevision({...revision,document:edited});
    const reopened = readAssetSource(bytes.buffer);
    assert.equal(reopened.recipeText,recipe);
    assert.equal(reopened.schemaText,ROVER_KIT_SCHEMA_YAML);
    assert.equal(reopened.schema,revision.schema);
    assert.equal(reopened.archetype,"scout");
    assert.equal(reopened.document.params.find(p=>p.id==="wheelR").default,350);
    assert.equal(reopened.document.params.find(p=>p.id==="track").expression,"wheelR * 4");
});

test("custom metadata and KHR physics follow live dimensions through two GLBs", async t => {
    const {compileAssetRevision, exportAssetRevision, readAssetInput} = await import("@pinkaphant/kolmo");
    const {applyCadRecipeParams} = await import("@khr3/cad/declarative");
    const {parseGlbJson} = await import("@khr3/core/glb");
    const schema = `name: probe/v1
units: mm
params:
  width: [250, 100, 1000, 10]
  span: [500, 200, 2000, 10]
  datum: [250, 100, 500, 10]
  weight: [2, 1, 20, 1, kg]
extras:
  inspection: {labels: [null, false, "A", {length: {$cad: span, unit: m}}]}
archetypes:
  probe:
    bodies:
      - id: Shell
        mass: "weight * span / datum"
        solids: [{box: [span, width, 100]}]
        extras: {record: {load: {$cad: "weight * span / datum", unit: kg}}}
        sockets:
          Port: {at: [width, 0, 0], extras: {offset: {$cad: width, unit: cm}}}
        triggers:
          - id: Field
            shape: {kind: sphere, radius: width}
            extras: {limits: [0, {$cad: width, unit: m}]}`;
    const recipe = "# original input\narchetype: probe\nwidth: 250\nspan: width * 2";
    let revision = resolveAssetRecipe(recipe, schema);
    const initial = compileAssetRevision(revision);
    t.after(()=>disposeKhrBundle(initial.bundle));
    assert.equal(initial.bundle.scene.getObjectByName("Shell").userData.record.load,4);
    for (const width of [500, 750]) {
        const doc = revision.document;
        revision = {...revision,document:{...doc,params:applyCadRecipeParams(doc.params,{width},doc.units)}};
        const built = compileAssetRevision(revision);
        t.after(()=>disposeKhrBundle(built.bundle));
        const scene = built.bundle.scene;
        const bytes = await exportAssetRevision(revision);
        const json = parseGlbJson(bytes.buffer);
        const extras = json.scenes[json.scene].extras;
        const node = name => json.nodes.find(n=>n.name===name);
        const mass = width * 4 / 250;
        const inspection = {labels:[null,false,"A",{length:width/500}]};
        assert.deepEqual(scene.userData.inspection, inspection);
        assert.deepEqual(extras.inspection, inspection);
        assert.deepEqual(Object.keys(extras).sort(), ["inspection","khrCad"]);
        assert.equal(extras.khrCad.kolmoSource.recipeText,recipe);
        assert.equal(extras.khrCad.kolmoSource.schemaText,schema);
        for (const [name, data] of Object.entries({
            Shell:{record:{load:mass}}, Port:{offset:width/1000}, Field:{limits:[0,width/1000]},
        })) {
            const userData = scene.getObjectByName(name).userData;
            for (const [key,value] of Object.entries(data)) assert.deepEqual(userData[key],value);
            assert.deepEqual(node(name).extras,data);
        }
        const physics = "KHR_physics_rigid_bodies";
        assert.ok(json.extensionsUsed.includes(physics));
        const shapes = json.extensions.KHR_implicit_shapes.shapes;
        const body = node("Shell").extensions[physics];
        const sensor = node("Field").extensions[physics].trigger;
        assert.equal(body.motion.mass,mass);
        assert.deepEqual(shapes[body.collider.geometry.shape].box.size,[width/500,width/1000,0.1]);
        assert.equal(shapes[sensor.geometry.shape].sphere.radius,width/1000);
        revision = readAssetInput(bytes.buffer);
        assert.equal(revision.schemaText,schema);
        assert.equal(revision.recipeText,recipe);
        assert.equal(revision.document.params.find(p=>p.id==="width").default,width);
        assert.equal(revision.document.params.find(p=>p.id==="span").expression,"width * 2");
        assert.deepEqual(revision.document.extras,structuredClone(doc.extras));
    }
});
