import assert from "node:assert/strict";
import test from "node:test";
import { lowerDeclarative } from "@khr3/cad/declarative";
import { compileCadDocument } from "@khr3/cad";
import { initRapier } from "@pinkaphant/kolmo";
const plain = v => JSON.parse(JSON.stringify(v));

await initRapier();

// A user's own extras, here ecctrl settings, at every level a schema can carry them.
const ECCTRL = { ecctrl: { maxVelLimit: 5, jumpVel: 4, floatHeight: 0.3 } };
const SCHEMA = {
  name: "ExtrasProbe",
  extras: { schemaLevel: true },
  archetypes: {
    crate: {
      name: "Crate",
      extras: { ...ECCTRL, archetypeLevel: true },
      bodies: [{
        id: "Lid", motion: "dynamic", density: 500,
        extras: { ...ECCTRL, bodyLevel: true },
        solids: [{ kind: "box", size: [0.5, 0.1, 0.5], at: [0, 0.05, 0] }],
        sockets: [{ id: "Handle", at: [0, 0.1, 0], extras: { socketLevel: true } }],
        triggers: [{ id: "Pickup", shape: { kind: "sphere", radius: 0.4 }, extras: { triggerLevel: true } }],
      }],
    },
  },
};

test("the agnostic schema compiler carries user extras into the compiled scene unchanged", () => {
  const { document } = lowerDeclarative(SCHEMA, { archetype: "crate" });
  assert.deepEqual(plain(document.extras), { schemaLevel: true, ...ECCTRL, archetypeLevel: true });
  const body = document.bodies.find(b => b.id === "Lid");
  assert.deepEqual(plain(body.extras), { ...ECCTRL, bodyLevel: true });

  const compiled = compileCadDocument(document);
  const scene = compiled.scene ?? compiled.root ?? compiled.group;
  assert.ok(scene, `compiled keys: ${Object.keys(compiled)}`);
  assert.deepEqual(plain(scene.userData), plain(document.extras));
  const lid = scene.getObjectByName("Lid");
  assert.ok(lid, "Lid node");
  const found = [];
  lid.traverse(o => { if (o.userData && Object.keys(o.userData).length) found.push([o.name, o.userData]); });
  const text = JSON.stringify(found);
  for (const key of ["bodyLevel", "socketLevel", "triggerLevel", "maxVelLimit"]) assert.ok(text.includes(key), `${key} in ${text}`);
});
