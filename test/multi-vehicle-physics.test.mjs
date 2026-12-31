import { planAssembly, letPartsOverlap } from "@khr3/r3f/assembly";
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import RAPIER from "@pinkaphant/rapier3d-simd-compat";
import { compileKolmogorovCarBundle, unpackKolmogorovGene } from "@pinkaphant/kolmo/cars";

before(async () => {
    await RAPIER.init();
});

function carBundle(archetype = "pickup") {
    return compileKolmogorovCarBundle({ ...unpackKolmogorovGene(0), shape: undefined, archetype });
}

function plannedColliders(plans) {
    const out = [];
    for (const plan of plans) {
        for (const c of plan.colliders) out.push({ body: plan.spec.nodeName, filter: c.spec.collisionFilter, groups: c.spec.collisionGroups });
        for (const part of plan.parts) {
            for (const c of part.colliders) out.push({ body: part.spec.nodeName, filter: c.spec.collisionFilter, groups: c.spec.collisionGroups });
        }
    }
    return out;
}

function countContacts(world, colA, colB) {
    let touching = 0;
    world.contactPair(colA, colB, (manifold) => {
        if (manifold.numContacts() > 0 || manifold.numSolverContacts() > 0) touching++;
    });
    return touching;
}

describe("multi-vehicle plain-Rapier contacts (no global collisionFilters, no JS contact hooks)", () => {
    it("planned vehicle colliders carry no global collisionFilter or collisionGroups masks", () => {
        const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
        try {
            for (const archetype of ["pickup", "suv-4door"]) {
                const colliders = plannedColliders(planAssembly(carBundle(archetype), world));
                assert.ok(colliders.length > 100, `${archetype} must plan >100 colliders`);
                for (const c of colliders) {
                    assert.equal(c.filter, undefined, `${archetype} ${c.body} must not have collisionFilter`);
                    assert.equal(c.groups, undefined, `${archetype} ${c.body} must not have collisionGroups`);
                }
            }
        } finally {
            world.free();
        }
    });

    it("letPartsOverlap suppresses same-car self-contacts with zero hooks, restores contacts on sever, and leaves other cars colliding", () => {
        const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
        try {
            const carAChassis = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, 0));
            const carADoor = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0.25, 0, 0));
            const carBChassis = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0.25, 0, 0));

            const colAChassis = world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1), carAChassis);
            const colADoor = world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1), carADoor);
            const colBChassis = world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1), carBChassis);

            const undo = letPartsOverlap(world, RAPIER, [carAChassis, carADoor]);
            world.step();

            world.forEachCollider((c) => assert.equal(c.activeHooks(), 0, "no collider may install a JS contact hook"));
            assert.equal(countContacts(world, colAChassis, colADoor), 0, "attached parts of car A must overlap cleanly");
            assert.ok(countContacts(world, colADoor, colBChassis) > 0, "car A's door must still collide with car B");
            assert.ok(countContacts(world, colAChassis, colBChassis) > 0, "car A's chassis must collide with car B");

            // Break off the door: removing the overlap joint restores self-collision with its own car.
            undo();
            carAChassis.setTranslation({ x: 0, y: 0, z: 0 }, true);
            carADoor.setTranslation({ x: 0.25, y: 0, z: 0 }, true);
            world.step();
            assert.ok(countContacts(world, colAChassis, colADoor) > 0, "a broken-off door must collide with its own car again");
        } finally {
            world.free();
        }
    });
});
