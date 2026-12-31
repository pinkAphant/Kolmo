import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as THREE from "three";
import { createWorld } from "koota";
import {
    ActorSessionTrait,
    ActorTrait,
    PilotedTag,
    VehicleTrait,
    WorldSessionTrait,
    kolmoActions,
    pilotOf,
    readPilotTelemetry,
    recordPersistentPartDamage,
    registerPersistentPart,
    removePersistentPart,
    resolveVehicleSockets,
    restorePersistentParts,
    serializePersistentParts,
    transferPersistentPart,
} from "@pinkaphant/kolmo/ecs/headless";
import { buildCarVehicleInput } from "@pinkaphant/kolmo/ecs";
import { inspectAndNormalizeSiAsset, validateSiScene } from "@pinkaphant/kolmo/gate";
import {
    SCREEN_ARCHETYPE_IDS,
    attachScreenSocketNode,
    compileScreenBundle,
    exportScreenKhrGlb,
    readScreenSocketSizeM,
    readScreenSocketTech,
    stampScreenApertureAtHit,
} from "@pinkaphant/kolmo/screens";
import {
    createLaminatedGlassUniforms,
    decimateClusterMesh,
    ensureMeterTangentUv2,
    shatterGeometryIntoOctants,
    stampLaminatedGlassCrack,
} from "@pinkaphant/kolmo/shatter";
import { validateKhrGlb } from "@pinkaphant/kolmo/cad";

describe("Headless Koota ECS, SI Asset Gate, Screen Stamper & Volumetric Shatter", () => {
    it("manages actor/vehicle PilotLink boarding, watercraft vs flight routing, and persistent donor-part damage", () => {
        const world = createWorld(WorldSessionTrait);
        const actions = kolmoActions(world);

        const actor = world.spawn(
            ActorTrait({ id: "player_1", handle: null }),
            ActorSessionTrait(),
        );
        const car = world.spawn(
            VehicleTrait({
                id: "car_alpha",
                label: "Bobby #1",
                isFlight: false,
                seatOffset: [0.42, 0.35, 0.1],
                exitOffset: [1.35, 0.9, -0.2],
                handle: null,
            }),
        );
        const boat = world.spawn(
            VehicleTrait({
                id: "boat_skiff",
                label: "Marina Skiff",
                isFlight: false,
                seatOffset: [0, 0.4, -0.3],
                exitOffset: [1.2, 0.8, -0.3],
                handle: null,
            }),
        );

        assert.equal(actions.boardVehicle(null, actor, car), true);
        assert.equal(pilotOf(world, car), actor);
        assert.equal(car.has(PilotedTag), true);
        assert.equal(actor.get(ActorSessionTrait)?.mode, "car");
        assert.equal(actor.get(ActorSessionTrait)?.pilotedVehicleId, "car_alpha");

        const telemetry = readPilotTelemetry(world, undefined, actor);
        assert.equal(telemetry.mode, "car");
        assert.equal(telemetry.vehicleLabel, "Bobby #1");

        assert.equal(actions.boardVehicle(null, actor, boat), true);
        assert.equal(pilotOf(world, car), undefined);
        assert.equal(car.has(PilotedTag), false);
        assert.equal(pilotOf(world, boat), actor);

        assert.equal(actions.exitVehicle(null, actor), true);
        assert.equal(pilotOf(world, boat), undefined);
        assert.equal(actor.get(ActorSessionTrait)?.mode, "foot");

        const boatScene = new THREE.Group();
        boatScene.userData.ecctrl = { water: { draftM: 0.35 } };
        const propStub = [{ maxThrust: 1800, position: [0, 0, -2] }];
        const boatSockets = resolveVehicleSockets({
            scene: boatScene,
            wheels: [],
            propellers: propStub,
            sockets: {},
            socketPoses: {},
        });
        assert.equal(boatSockets.isFlight, false, "watercraft with marine thruster must NOT enter 6DOF flight mode");

        const jetScene = new THREE.Group();
        const jetSockets = resolveVehicleSockets({
            scene: jetScene,
            wheels: [],
            propellers: propStub,
            sockets: {},
            socketPoses: {},
        });
        assert.equal(jetSockets.isFlight, true);

        const carInput = buildCarVehicleInput({
            keys: { forward: true, leftward: true, brake: false, run: true },
        });
        assert.equal(carInput.forward, true);
        assert.equal(carInput.steerLeft, true);
        assert.equal(carInput.boost, true);

        registerPersistentPart(world, {
            partId: "door_fl_001",
            donorVehicleId: "car_alpha",
            socketName: "door_fl",
            ownerId: "nat",
            glbKey: "kolmo://cars/suv-4door#door_fl",
            damageWords: [1, 2, 3, 4, 5],
        });
        const damaged = recordPersistentPartDamage(world, "door_fl_001", [10, 20, 30, 40, 50]);
        assert.equal(damaged?.damageRevision, 1);
        assert.deepEqual(damaged?.damageWords, [10, 20, 30, 40, 50]);

        const moved = transferPersistentPart(world, "door_fl_001", "car_beta", "door_fl");
        assert.equal(moved?.donorVehicleId, "car_beta");
        assert.equal(moved?.damageRevision, 2);

        const snapshot = serializePersistentParts(world);
        assert.equal(snapshot.length, 1);
        assert.equal(removePersistentPart(world, "door_fl_001"), true);
        assert.equal(serializePersistentParts(world).length, 0);

        restorePersistentParts(world, snapshot);
        assert.equal(serializePersistentParts(world)[0]?.donorVehicleId, "car_beta");
        world.destroy();
    });

    it("normalizes non-unit scale scenes to [1, 1, 1] SI meters, grounds minY = 0, and preserves sockets in gate", () => {
        const root = new THREE.Group();
        root.scale.set(0.01, 0.01, 0.01);
        const boxMesh = new THREE.Mesh(
            new THREE.BoxGeometry(200, 100, 80),
            new THREE.MeshStandardMaterial(),
        );
        boxMesh.name = "Crate";
        boxMesh.position.set(10, 90, -20);
        root.add(boxMesh);

        const socket = new THREE.Object3D();
        socket.name = "Socket_Grab";
        socket.position.set(10, 140, -20);
        root.add(socket);

        const res = inspectAndNormalizeSiAsset(root, { min: 0.2, max: 10 }, { bake: true });
        assert.equal(res.valid, true, `SI gate issues: ${res.issues.join(", ")}`);
        assert.ok(Math.abs(res.sizeM[0] - 2.0) < 1e-3);
        assert.ok(Math.abs(res.sizeM[1] - 1.0) < 1e-3);
        assert.ok(Math.abs(res.sizeM[2] - 0.8) < 1e-3);

        const postCheck = validateSiScene(root, { min: 0.2, max: 10 });
        assert.equal(postCheck.valid, true);

        const bounds = new THREE.Box3().setFromObject(root);
        assert.ok(Math.abs(bounds.min.y) < 1e-3, `Expected grounded minY ≈ 0, got ${bounds.min.y}`);
        const grabWorld = new THREE.Vector3();
        socket.getWorldPosition(grabWorld);
        assert.ok(Math.abs(grabWorld.y - 1.0) < 1e-2, `Socket_Grab should sit at top of 1.0m crate, got ${grabWorld.y}`);
    });

    it("compiles procedural KHR screens and stamps diegetic screen sockets via BVH hit projection", async () => {
        assert.ok(SCREEN_ARCHETYPE_IDS.length >= 4);
        const archetype = SCREEN_ARCHETYPE_IDS[0];
        const screenBundle = compileScreenBundle(archetype);
        assert.ok(screenBundle.bodies.length >= 1);
        const screenGlb = await exportScreenKhrGlb(archetype);
        assert.equal(validateKhrGlb(screenGlb).valid, true);

        const cabinet = new THREE.Group();
        const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.6, 0.6), new THREE.MeshStandardMaterial());
        bodyMesh.name = "ArcadeCabinet";
        cabinet.add(bodyMesh);
        cabinet.updateMatrixWorld(true);

        const stamped = stampScreenApertureAtHit(cabinet, bodyMesh, 8, {
            socketName: "Socket_Screen",
            rayDirection: [0, 0, -1],
        });
        assert.ok(stamped.pose.name === "Socket_Screen");
        const screenSize = readScreenSocketSizeM(cabinet, "Socket_Screen");
        assert.ok(screenSize);
        assert.ok(Math.abs(screenSize[0] - 0.8) < 1e-2 && Math.abs(screenSize[1] - 1.6) < 1e-2);

        attachScreenSocketNode(cabinet, [0, 0.7, 0.3], [0, 0, 0, 1], [0.32, 0.12], "Socket_VFD", "vfd");
        assert.equal(readScreenSocketTech(cabinet, "Socket_VFD"), "vfd");
        assert.deepEqual(
            readScreenSocketSizeM(cabinet, "Socket_VFD")?.map((v) => Math.round(v * 100)),
            [32, 12],
        );
    });

    it("shatters meshes into closed 3D volumetric octant shards and stamps analytic laminated-glass cracks", () => {
        const sphere = new THREE.SphereGeometry(0.5, 16, 12);
        const decimated = decimateClusterMesh(sphere, 0.08);
        assert.ok(decimated.getAttribute("position").count > 12);

        const shards = shatterGeometryIntoOctants(sphere, { decimateCellM: 0.05 });
        assert.equal(shards.length, 8, "Centered sphere should fracture into 8 volumetric octant shards");
        for (const shard of shards) {
            assert.ok(shard.hullVertices.length >= 12, "Shard convex hull needs >= 4 non-coplanar vertices");
            assert.ok(shard.volumeApproxM3 > 1e-4);
            shard.geometry.dispose();
        }
        decimated.dispose();
        sphere.dispose();

        const pane = new THREE.BoxGeometry(0.9, 0.55, 0.006);
        const uv2 = ensureMeterTangentUv2(pane);
        assert.equal(uv2.itemSize, 2);
        const uniforms = createLaminatedGlassUniforms();
        const slot = stampLaminatedGlassCrack(uniforms, 0.12, -0.05, 0.24, 0.9);
        assert.equal(slot, 0);
        assert.equal(uniforms.uCrackCount.value, 1);
        assert.ok(Math.abs(uniforms.uCracks.value[0].z - 0.24) < 1e-6);
        pane.dispose();
    });
});
