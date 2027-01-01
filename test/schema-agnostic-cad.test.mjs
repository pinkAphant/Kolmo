import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as THREE from "three";
import {
  CAR_YAML_RECIPE,
  DEFAULT_CAD_ARCHETYPES,
  FASTBACK_OVERRIDE_RECIPE_YAML,
  KOLMO_V1_SCHEMA,
  ROVER_KIT_RECIPE_YAML,
  ROVER_KIT_SCHEMA_YAML,
  STARTER_CAR_DOCUMENT,
  TURRET_RIG_RECIPE_YAML,
  TURRET_RIG_SCHEMA_YAML,
  compileWithSchema,
  createDeclarativeSchemaAdapter,
  disposeKhrBundle,
  dragLandmark,
  listSchemaArchetypes,
  validateKhrGlb,
} from "@pinkaphant/kolmo/cad";
import { admitAsset } from "@pinkaphant/kolmo/gate";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

function findMeshColorHex(root, nameSubstring) {
  let found = null;
  root.traverse((obj) => {
    if (found || !(obj instanceof THREE.Mesh)) return;
    if (!obj.name.includes(nameSubstring)) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (mat && "color" in mat && mat.color instanceof THREE.Color) {
      found = `#${mat.color.getHexString()}`;
    }
  });
  return found;
}

describe("Declarative Schema + Recipe CAD Compiler (schemaAgnostic)", () => {
  it("falls back cleanly across DEFAULT_CAD_ARCHETYPES (225 presets), kolmo/v1 YAML, raw KhrCadDocument, and JS CadSchemaAdapter", async () => {
    assert.equal(DEFAULT_CAD_ARCHETYPES.length, 225);

    // 1. Zero-config default fallback -> parametric_car
    const def = compileWithSchema();
    assert.equal(def.schema, KOLMO_V1_SCHEMA.name);
    assert.equal(def.archetype, "parametric_car");
    assert.ok(def.compiled.landmarks.length >= 15);
    assert.equal(validateKhrGlb(await def.compiled.toGlb(true)).valid, true);

    // 2. Tiny 3-line zero-config override on built-in "fastback" archetype (object + YAML)
    const pinkFastbackObj = compileWithSchema({
      recipe: { archetype: "fastback", wheelR: 360, paint: "#ff2d95" },
    });
    assert.equal(pinkFastbackObj.archetype, "01_fastback_coupe_car");
    assert.equal(pinkFastbackObj.compiled.values.wheelR, 360);
    assert.equal(findMeshColorHex(pinkFastbackObj.compiled.scene, "FastbackCabin"), "#ff2d95");
    assert.equal(findMeshColorHex(pinkFastbackObj.compiled.scene, "HoodPanel"), "#ff2d95");
    // Verify tire collider actually resized to 0.36 m radius (not stale 0.32 m)
    const tireMesh = pinkFastbackObj.compiled.scene.getObjectByName("TireF");
    assert.ok(tireMesh, "Expected TireF mesh in compiled fastback scene");
    const tireBox = new THREE.Box3().setFromObject(tireMesh);
    const tireHeight = tireBox.max.y - tireBox.min.y;
    assert.ok(Math.abs(tireHeight - 0.72) < 1e-3, `Expected 0.72m tire diameter for wheelR=360mm, got ${tireHeight}`);
    assert.equal(validateKhrGlb(await pinkFastbackObj.compiled.toGlb(true)).valid, true);

    const pinkFastbackYaml = compileWithSchema({ recipe: FASTBACK_OVERRIDE_RECIPE_YAML });
    assert.equal(pinkFastbackYaml.compiled.values.wheelR, 360);
    assert.equal(pinkFastbackYaml.compiled.values.trackHalf, 820);
    assert.equal(findMeshColorHex(pinkFastbackYaml.compiled.scene, "FrontClip"), "#ff2d95");

    // 3. Full kolmo/v1 YAML recipe
    const kolmoYaml = compileWithSchema({ recipe: CAR_YAML_RECIPE });
    assert.equal(kolmoYaml.schema, "kolmo/v1");
    assert.equal(kolmoYaml.compiled.joints.length, 3);
    assert.equal(validateKhrGlb(await kolmoYaml.compiled.toGlb(true)).valid, true);

    // 4. Raw canonical KhrCadDocument
    const rawDoc = compileWithSchema({ recipe: STARTER_CAR_DOCUMENT, overrides: { wheelRadius: 0.42 } });
    assert.equal(rawDoc.schema, "khr3/cad");
    assert.equal(rawDoc.compiled.values.wheelRadius, 0.42);
    assert.equal(validateKhrGlb(await rawDoc.compiled.toGlb(true)).valid, true);

    // 5. Legacy JS callback CadSchemaAdapter still works identically
    const customJsAdapter = {
      name: "js-callback/v1",
      lower(recipe) {
        return {
          name: "JsBox",
          bodies: [{ id: "Root", motion: "dynamic", solids: [{ kind: "box", size: [recipe.w, recipe.h, recipe.d] }] }],
        };
      },
    };
    const jsRes = compileWithSchema({ schema: customJsAdapter, recipe: { w: 1.2, h: 0.5, d: 0.8 } });
    assert.equal(jsRes.schema, "js-callback/v1");
    assert.equal(validateKhrGlb(await jsRes.compiled.toGlb(true)).valid, true);
  });

  it("compiles YAML declarative schemas with mm/in units, aliases, palette, 3D handles, extends, and physics joints to valid KHR GLB", async () => {
    assert.deepEqual(listSchemaArchetypes(ROVER_KIT_SCHEMA_YAML), ["scout", "hauler"]);

    // Rover Kit (mm + aliases `wheel -> wheelR`, `color -> paint` + 3D handle tangent scaling + seam hinge + breakaway)
    const rover = compileWithSchema({
      schema: ROVER_KIT_SCHEMA_YAML,
      recipe: ROVER_KIT_RECIPE_YAML,
    });
    assert.equal(rover.schema, "rover-kit/v1");
    assert.equal(rover.archetype, "scout");
    assert.equal(rover.compiled.values.wheelR, 320);
    assert.equal(findMeshColorHex(rover.compiled.scene, "Canopy"), "#ff2d95");
    assert.equal(rover.compiled.joints.length, 1);
    assert.equal(rover.compiled.joints[0].kind, "revolute");
    assert.equal(rover.compiled.breakaways.length, 1);
    assert.equal(rover.compiled.breakaways[0].maxForceN, 2600);

    // Dimensional check on 3D handle tangent: dragging +0.04 m up along Y with tangent [0, 2, 0] mm/mm = [0, 0.002, 0] m/mm -> +20 mm wheelR
    const wheelHandle = rover.compiled.landmarks.find((lm) => lm.id === "wheelR");
    assert.ok(wheelHandle, "Expected wheelR 3D landmark handle");
    assert.ok(Math.abs(wheelHandle.worldTangent[1] - 0.002) < 1e-7);
    const draggedWheelR = dragLandmark(wheelHandle.descriptor, [0, 0.04, 0]);
    assert.ok(Math.abs(draggedWheelR - 340) < 1e-6, `Expected dragged wheelR=340, got ${draggedWheelR}`);
    assert.equal(validateKhrGlb(await rover.compiled.toGlb(true)).valid, true);

    // Inherited archetype (`hauler` extends `scout`): keeps parent wheelbase handle + adds CargoBed body + fixed joint
    const hauler = compileWithSchema({
      schema: ROVER_KIT_SCHEMA_YAML,
      recipe: { archetype: "hauler", color: "#22c55e" },
    });
    assert.equal(hauler.archetype, "hauler");
    assert.equal(hauler.compiled.values.wheelbase, 2020);
    assert.ok(hauler.compiled.landmarks.some((lm) => lm.id === "wheelbase"), "Inherited wheelbase handle preserved");
    assert.equal(hauler.document.bodies.length, 3);
    assert.equal(hauler.compiled.joints.length, 2);
    assert.equal(findMeshColorHex(hauler.compiled.scene, "Canopy"), "#22c55e");
    assert.equal(validateKhrGlb(await hauler.compiled.toGlb(true)).valid, true);

    // Imperial units (`units: in` -> 0.0254 m/in) + gear profile + radial repeat + revolute joint
    const turret = compileWithSchema({
      schema: TURRET_RIG_SCHEMA_YAML,
      recipe: TURRET_RIG_RECIPE_YAML,
    });
    assert.equal(turret.schema, "turret-rig/v1");
    assert.equal(turret.compiled.values.mastH, 30);
    assert.equal(turret.compiled.joints.length, 1);
    const mastMesh = turret.compiled.scene.getObjectByName("Mast");
    assert.ok(mastMesh, "Expected Mast mesh");
    const mastBox = new THREE.Box3().setFromObject(mastMesh);
    const mastHeightM = mastBox.max.y - mastBox.min.y;
    assert.ok(Math.abs(mastHeightM - 30 * 0.0254) < 1e-3, `Expected 30 in (${30 * 0.0254}m), got ${mastHeightM}m`);
    assert.equal(findMeshColorHex(turret.compiled.scene, "Core"), "#a855f7");
    assert.equal(validateKhrGlb(await turret.compiled.toGlb(true)).valid, true);
  });

  it("compiles a brand-new JSON declarative schema (cm units + conditionals + adapter factory) to valid KHR physics + GLB", async () => {
    const jsonSchema = JSON.stringify({
      name: "bench-kit/v1",
      units: "cm",
      aliases: { w: "width", tint: "topColor" },
      palette: {
        wood: ["#c28b52", 0.72, 0.04],
        frame: ["#1f2937", 0.48, 0.78],
      },
      params: {
        width: { label: "Table width", default: 140, min: 80, max: 240, step: 5 },
        height: [76, 55, 110, 2],
      },
      archetypes: {
        workbench: {
          bodies: [
            {
              id: "Frame",
              motion: "fixed",
              solids: [
                { name: "Top", box: ["$width", 5, 70], y0: "height - 5", color: "$topColor", roughness: 0.65 },
                { name: "Leg", box: [6, "height - 5", 6], y0: 0, at: ["width * 0.5 - 8", 0, 26], mat: "frame", mirror: ["x", "z"] },
                { name: "Shelf", box: ["width - 20", 3, 56], y0: 22, mat: "wood", when: "$hasShelf" },
              ],
              sockets: { Socket_Lamp: [0, "$height", -26] },
            },
            {
              id: "Drawer",
              mass: 6,
              solids: [
                { name: "DrawerBox", tub: ["width * 0.45", 12, 48, 2], y0: "height - 20", at: [0, 0, 6], mat: "wood" },
              ],
              joint: {
                parent: "Frame",
                kind: "prismatic",
                pivot: [0, "height - 14", 6],
                axis: [0, 0, 1],
                range: [0, 38],
                damping: 3,
              },
            },
          ],
        },
      },
    });

    const jsonRecipe = JSON.stringify({
      archetype: "workbench",
      w: 180,
      tint: "#ff2d95",
      hasShelf: true,
    });

    const res = compileWithSchema({ schema: jsonSchema, recipe: jsonRecipe });
    assert.equal(res.schema, "bench-kit/v1");
    assert.equal(res.compiled.values.width, 180);
    assert.equal(findMeshColorHex(res.compiled.scene, "Top"), "#ff2d95");
    assert.ok(res.compiled.scene.getObjectByName("Shelf"), "Expected conditional Shelf when hasShelf=true");

    // Verify cm -> m conversion on Top width (180 cm = 1.80 m) and prismatic joint range (38 cm = 0.38 m)
    const topMesh = res.compiled.scene.getObjectByName("Top");
    assert.ok(topMesh);
    const topBox = new THREE.Box3().setFromObject(topMesh);
    assert.ok(Math.abs(topBox.max.x - topBox.min.x - 1.8) < 1e-3);
    assert.equal(res.compiled.joints[0].kind, "prismatic");
    assert.deepEqual(res.compiled.joints[0].limitsRadOrM, [0, 0.38]);

    const glb = await res.compiled.toGlb(true);
    const report = validateKhrGlb(glb);
    assert.equal(report.valid, true, `bench-kit GLB invalid: ${report.issues.join("; ")}`);

    // Conditional false omits Shelf, and createDeclarativeSchemaAdapter lowers identically
    const adapter = createDeclarativeSchemaAdapter(jsonSchema);
    const noShelf = compileWithSchema({ schema: adapter, recipe: { archetype: "workbench", topColor: "#38bdf8", hasShelf: false } });
    assert.equal(noShelf.compiled.scene.getObjectByName("Shelf"), undefined);
  });
});

it("keeps dimensional expressions in KHR3 across YAML, JSON, aliases and tagged overrides", async () => {
  const schema = {
    name: "slider",
    units: "mm",
    params: {
      reach: { unit: "cm", default: 20, min: 10, max: 80, step: 1,
        handle: { position: ["reach / 2", 0, 0], tangent: [5, 0, 0] } },
      gap: [0.05, 0, 0.1, 0.01, "m"],
      weight: [2000, 1, 5000, 1, "g"],
    },
    bodies: [
      { id: "Base", solids: [{ box: [100, 100, 100] }] },
      { id: "Slider", mass: "$weight", solids: [{ box: ["reach + gap + 10", 50, 40] }],
        sockets: { Tip: ["reach + gap", 0, 0] },
        joint: { parent: "Base", kind: "prismatic", rangeMm: [0, "$reach"], drive: { posMm: 100 } } },
    ],
  };
  const { document, compiled } = compileWithSchema({ schema, overrides: { reach: { value: 300, unit: "mm" } } });
  assert.equal(document.units, "mm");
  assert.equal(document.bodies[1].solids[0].size[0], "reach + gap + 10");
  assert.equal(compiled.values.reach, 30);
  assert.equal(compiled.siValues.reach, 0.3);
  assert.equal(compiled.siValues.weight, 2);
  assert.deepEqual(compiled.joints[0].limitsRadOrM, [0, 0.3]);
  assert.deepEqual(compiled.landmarks[0].worldTangent, [0.005, 0, 0]);
  assert.equal(compiled.scene.getObjectByName("Tip").position.x, 0.35);
  const slider = compiled.scene.getObjectByName("Slider");
  assert.ok(Math.abs(new THREE.Box3().setFromObject(slider).getSize(new THREE.Vector3()).x - 0.36) < 1e-6);
  const plain = compileWithSchema({ recipe: document, overrides: { reach: 30 } }).compiled;
  assert.deepEqual(plain.siValues, compiled.siValues);
  assert.equal(validateKhrGlb(await plain.toGlb()).valid, true);
  assert.throws(() => compileWithSchema({schema, recipe:{reach:{value:1, unit:"kg"}}}), /dimensions/);
  schema.bodies[1].solids[0].box[0] = "reach + weight";
  assert.throws(() => compileWithSchema({schema}), /dimensions/);
});

it("tiny vehicle recipes keep ecctrl metadata and handles aligned with edited wheels", async () => {
  for (const [recipe, overrides, name, radius, width] of [
    [{archetype:"fastback",wheelR:360}, {}, "wheel_fl", 0.36, 0.23],
    [STARTER_CAR_DOCUMENT, {wheelRadius:0.42,wheelWidth:0.3}, "Wheel_FL", 0.42, 0.3],
  ]) {
    const {compiled} = compileWithSchema({recipe,overrides});
    const glb = await compiled.toGlb();
    const admitted = await admitAsset(new Uint8Array(glb));
    try {
      assert.equal(admitted.kind, "vehicle");
      assert.equal(admitted.scaleApplied, 1);
      assert.equal(admitted.bundle.wheels.length, 4);
    } finally {
      disposeKhrBundle(admitted.bundle);
    }
    const json = JSON.parse(Buffer.from(glb,20,new DataView(glb).getUint32(12,true)).toString());
    const wheel = json.nodes.find(node => node.name === name);
    assert.equal(wheel.extras.ecctrl.radius, radius);
    assert.equal(wheel.extras.ecctrl.width, width);
    assert.equal(wheel.translation?.[1] ?? wheel.matrix[13], radius);
    for (const node of json.nodes) {
      const scale = node.matrix
        ? new THREE.Vector3().setFromMatrixScale(new THREE.Matrix4().fromArray(node.matrix)).toArray()
        : node.scale ?? [1,1,1];
      assert.ok(scale.every(v=>Math.abs(v-1)<1e-6));
    }
    if (name === "wheel_fl") {
      const handle = compiled.landmarks.find(l => l.id === "wheelR");
      assert.equal(handle.value, 360);
      assert.ok(Math.abs(dragLandmark(handle.descriptor,[0,0.04,0])-380)<1e-10);
    } else {
      const handle=compiled.landmarks.find(l=>l.id==="wheelRadius");
      assert.ok(Math.abs(dragLandmark(handle.descriptor,[0,0.04,0])-0.44)<1e-10);
    }
  }
});

it("keeps hinged panels clear of the chassis and parameter tangents in sync with their handles", () => {
  const { compiled } = compileWithSchema({recipe:STARTER_CAR_DOCUMENT});
  const bounds = name => new THREE.Box3().setFromObject(compiled.scene.getObjectByName(name));
  assert.ok(bounds("Tailgate").min.y > bounds("RearBumper").max.y);
  assert.ok(bounds("Hood").min.y > bounds("FrontFenderDeck").max.y);
  for (const lm of compiled.landmarks) {
    const next = compileWithSchema({ recipe: STARTER_CAR_DOCUMENT, overrides: { [lm.id]: lm.value + lm.step } });
    const edited = next.compiled.landmarks.find(other => other.id === lm.id);
    const delta = edited.worldPosition.map((n,i) => n-lm.worldPosition[i]);
    assert.ok(Math.abs(dragLandmark(lm.descriptor,delta)-lm.value-lm.step)<1e-8,lm.id);
  }
});

it("never reinterprets conflicting recipe units as the built-in document's units", async () => {
  for (const [archetype, key, units, value, unit, si, native] of [
    ["parametric_car", "bodyWidth", "mm", 1850, "mm", 1.85, 1.85],
    ["fastback", "wheelR", "m", 0.36, "m", 0.36, 360],
  ]) {
    assert.throws(() => compileWithSchema({recipe: {archetype, units, [key]: value}}), /units conflict/);
    const expected = await compileWithSchema({recipe: {archetype, [key]: native}}).compiled.toGlb();
    for (const fields of [{[key]: {value, unit}}, {params: {[key]: {value, unit}}}]) {
      const {compiled} = compileWithSchema({recipe: {archetype, ...fields}});
      assert.equal(compiled.siValues[key], si);
      assert.deepEqual(await compiled.toGlb(), expected);
    }
    assert.throws(() => compileWithSchema({recipe: {archetype, [key]: {value, unit: "kg"}}}), /dimensions/);
    assert.throws(() => compileWithSchema({recipe: {archetype, [key]: "invalid"}}), /Invalid override/);
  }
});

it("lowers authored loft sections and updates their physical dimensions on override", async () => {
  const section = z => [[0, 0, z], ["width", 0, z], ["width", 250, z], [0, 250, z]];
  const recipe = {
    kolmo: 1, name: "SectionedHull", units: "mm",
    params: { width: [75, 50, 150, 1, "cm"] },
    bodies: [{ id: "Hull", motion: "dynamic", solids: [
      { name: "Shell", loft: [section(0), section("width * 2")], density: 400 },
    ] }],
  };
  for (const width of [75, 125]) {
    const { compiled } = compileWithSchema({ recipe, overrides: { width } });
    const mesh = compiled.scene.getObjectByName("Shell");
    const size = new THREE.Box3().setFromObject(mesh).getSize(new THREE.Vector3());
    assert.deepEqual(size.toArray(), [width / 100, 0.25, width / 50]);
    assert.equal(compiled.specs[0].motion.mass, width * width / 50);
    assert.equal(validateKhrGlb(await compiled.toGlb()).valid, true);
  }
  recipe.bodies[0].solids[0].loft[0][0] = [0, 0];
  assert.throws(() => compileWithSchema({ recipe }), /3D loft point/);
});
