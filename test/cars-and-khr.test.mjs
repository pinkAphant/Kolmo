import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadKhrGlb, parseGlbJson, validateKhrGlb } from "@pinkaphant/kolmo/cad";
import {
    DERBY_PANEL_ROLES,
    GENE_WORD,
    buildVehicle,
    carRecipeDefault,
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    editCarDimensions,
    exportKhrBundleToGlb,
    exportKolmogorovCarGlb,
    formatKolmogorovGene,
    packKolmogorovGene,
    parseKolmogorovGene,
    sampleCarStencil,
    trainCarStencil,
    unpackKolmogorovGene,
} from "@pinkaphant/kolmo/cars";
import { getArchetype, initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

const ALL_ARCHETYPES = [
    "pickup",
    "pickup-ext",
    "car-2door-trunk",
    "car-4door-trunk",
    "minivan",
    "suv-4door",
];

describe("@pinkaphant/kolmo/cars — procedural CAD compiler, KHR GLB invariants & CarStencil", () => {
    it("compiles and exports all 6 vehicle archetypes with no collider-separating filters and pure extras.ecctrl visual wheels", async () => {
        const baseDefault = { ...unpackKolmogorovGene(0), shape: undefined };
        for (const archetype of ALL_ARCHETYPES) {
            const loadout = {
                ...baseDefault,
                archetype,
                ...(archetype === "pickup-ext" ? { fourDoor: true } : {}),
            };
            const gene = packKolmogorovGene(loadout);
            const bundle = compileKolmogorovCarBundle(loadout);

            // The only filter is the one for drawn trim that collides with nothing. No filter keeps
            // real colliders apart, so the chassis still hits the world and every panel.
            const inert = filter => filter.collideWithSystems?.length === 0 && !filter.notCollideWithSystems;
            for (const filter of bundle.collisionFilters ?? []) {
                assert.ok(inert(filter), `${archetype} bundle carries a collision filter that separates colliders`);
            }
            for (const body of bundle.bodies) {
                for (const col of body.colliders) {
                    if (col.collisionFilter === undefined) continue;
                    assert.ok(inert(bundle.collisionFilters[col.collisionFilter]), `${archetype} collider on ${body.nodeName} separates colliders`);
                }
            }

            const bodyNames = new Set(bundle.bodies.map((b) => b.nodeName));
            for (const role of DERBY_PANEL_ROLES) {
                assert.ok(bodyNames.has(role), `${archetype} bundle missing canonical derby body "${role}"`);
            }

            assert.ok(bundle.totalDynamicMass > 500, `${archetype} totalDynamicMass (${bundle.totalDynamicMass}) <= 500 kg`);
            assert.ok(bundle.sockets.Socket_DriverSeat, `${archetype} missing Socket_DriverSeat`);
            assert.ok(bundle.sockets.Socket_DriverExit, `${archetype} missing Socket_DriverExit`);
            assert.equal(bundle.wheels.length, 4, `${archetype} expected 4 wheels`);
            assert.ok((bundle.tune?.engineHorsepower ?? 0) > 0, `${archetype} missing tune.engineHorsepower`);

            const glb = await exportKhrBundleToGlb(bundle);
            assert.ok(glb.byteLength > 4096, `${archetype} exported GLB unexpectedly tiny`);

            const report = validateKhrGlb(glb);
            assert.equal(
                report.valid,
                true,
                `${archetype} failed validateKhrGlb: ${report.issues.join("; ")}`,
            );

            const json = parseGlbJson(glb);
            const rootKhr = json.extensions?.KHR_physics_rigid_bodies ?? {};

            for (const filter of rootKhr.collisionFilters ?? []) {
                assert.ok(inert(filter), `${archetype} GLB root carries a collision filter that separates colliders`);
            }
            const rawJsonText = JSON.stringify(json);
            assert.equal(
                rawJsonText.includes("notCollideWithSystems"),
                false,
                `${archetype} GLB JSON must not carry global notCollideWithSystems`,
            );
            assert.equal(
                rawJsonText.includes("vehicleShell"),
                false,
                `${archetype} GLB JSON must not carry global vehicleShell collisionSystem`,
            );

            const allWheelPrefixNodes = (json.nodes ?? []).filter(
                (n) => typeof n.name === "string" && n.name.startsWith("wheel_"),
            );
            for (const n of allWheelPrefixNodes) {
                const khr = n.extensions?.KHR_physics_rigid_bodies ?? {};
                for (const key of ["motion", "collider", "joint"]) {
                    assert.equal(
                        khr[key],
                        undefined,
                        `${archetype} ${n.name} must NOT carry KHR_physics_rigid_bodies ${key} (wheels are ecctrl ShapeCast, triggers only)`,
                    );
                }
            }
            const wheelNodes = allWheelPrefixNodes.filter((n) => Boolean(n.extras?.ecctrl));
            assert.equal(wheelNodes.length, 4, `${archetype} GLB expected 4 wheel_* anchor nodes with extras.ecctrl`);
            for (const wn of wheelNodes) {
                const ecctrl = wn.extras.ecctrl;
                assert.ok(ecctrl, `${archetype} ${wn.name} missing node.extras.ecctrl`);
                assert.ok(ecctrl.radius > 0.15 && ecctrl.radius < 0.8, `${archetype} ${wn.name} invalid radius`);
                assert.ok(ecctrl.width > 0.1 && ecctrl.width < 0.6, `${archetype} ${wn.name} invalid width`);
                assert.ok(ecctrl.travel > 0.05, `${archetype} ${wn.name} invalid suspension travel`);
                assert.ok(ecctrl.springK > 1000, `${archetype} ${wn.name} missing springK`);
                assert.ok(ecctrl.dampingC > 100, `${archetype} ${wn.name} missing dampingC`);
                assert.equal(typeof ecctrl.steer, "boolean");
                assert.equal(typeof ecctrl.drive, "boolean");
                assert.equal(typeof ecctrl.brake, "boolean");
            }

            const sceneExtras = json.scenes?.[json.scene ?? 0]?.extras;
            const rootTune = sceneExtras?.ecctrl?.tune ?? sceneExtras?.tune;
            assert.ok(rootTune?.engineHorsepower > 0, `${archetype} GLB scene extras missing ecctrl.tune`);

            const reloaded = await loadKhrGlb(glb);
            assert.ok(reloaded.bodies.length >= 7, `${archetype} reloaded KHR bodies count (${reloaded.bodies.length}) < 7`);
            assert.equal(
                reloaded.bodies.some((b) => b.nodeName.startsWith("wheel_")),
                false,
                `${archetype} reloaded KHR bodies must never contain wheel_* rigid bodies`,
            );

            if (archetype === "pickup" || archetype === "suv-4door") {
                const geneGlb = await exportKolmogorovCarGlb(gene);
                assert.equal(validateKhrGlb(geneGlb).valid, true);
            }
        }
    });

    it("eliminates the suv-4door rear trunk-bustle overhang so the SUV greenhouse runs cleanly to the rear liftgate", () => {
        const suvRearLenM = carRecipeDefault("suv-4door", "rearLenM");
        const suvHoodLenM = carRecipeDefault("suv-4door", "hoodLenM");
        const suvCabLenM = carRecipeDefault("suv-4door", "cabLenM");
        const suvLengthM = carRecipeDefault("suv-4door", "lengthM");
        assert.ok(
            suvRearLenM <= 0.12,
            `suv-4door rearLenM (${suvRearLenM} m) must stay flush with the rear D-pillar/liftgate`,
        );
        assert.equal(
            Math.round((suvHoodLenM + suvCabLenM + suvRearLenM) * 1000),
            Math.round(suvLengthM * 1000),
            "suv-4door hoodLenM + cabLenM + rearLenM must sum to lengthM",
        );

        const rig = buildVehicle("suv-4door");
        try {
            const { indexedHull } = rig;
            const { frame, planes, faceTags, spec } = indexedHull;

            const rearShelfSpanM = planes.zCabBack - planes.zRear;
            assert.ok(
                rearShelfSpanM <= 0.121,
                `suv-4door zCabBack - zRear (${rearShelfSpanM.toFixed(3)} m) leaves a rear trunk bustle`,
            );
            assert.ok(
                frame.zRoofRear < spec.rearAxleZ + 0.15,
                `suv-4door zRoofRear (${frame.zRoofRear.toFixed(3)}) must extend over rear cargo bay`,
            );
            assert.ok(
                planes.zRearDoorRear !== undefined && planes.zRearDoorRear > planes.zCabBack + 0.15,
                "suv-4door must preserve positive D-pillar/quarter-window span behind rear doors",
            );

            const tags = new Set(faceTags);
            for (const required of [
                "liftgate",
                "backlight",
                "door_fl",
                "door_fr",
                "door_rl",
                "door_rr",
                "glass_quarter_l",
                "glass_quarter_r",
            ]) {
                assert.ok(tags.has(required), `suv-4door hull missing expected panel tag "${required}"`);
            }
            assert.equal(tags.has("trunk"), false, "suv-4door hull must not emit sedan trunk tag");
            assert.equal(tags.has("bed_l"), false, "suv-4door hull must not emit pickup bed_l tag");
        } finally {
            rig.dispose();
        }
    });

    it("round-trips 32-bit and extended 5-byte Kolmogorov car genes and compiles thruster 6DOF flight rigs", () => {
        const baseDefault = { ...unpackKolmogorovGene(0), shape: undefined };
        for (const archetype of ALL_ARCHETYPES) {
            const loadout = {
                ...baseDefault,
                archetype,
                drivetrain: "awd",
                dualExhaust: true,
                fenderFlares: true,
                addThrusters: archetype === "car-2door-trunk",
                ...(archetype === "pickup-ext" ? { fourDoor: true } : {}),
            };
            const gene = packKolmogorovGene(loadout);
            if (archetype !== "pickup" && archetype !== "car-2door-trunk") {
                assert.ok(gene >= GENE_WORD, `${archetype} extended gene should set variant high byte`);
            }
            const hex = formatKolmogorovGene(gene);
            assert.equal(parseKolmogorovGene(hex), gene);

            const unpacked = unpackKolmogorovGene(gene);
            assert.equal(unpacked.archetype, archetype);
            assert.equal(unpacked.drivetrain, "awd");
            assert.equal(unpacked.dualExhaust, true);
            assert.equal(unpacked.fenderFlares, true);
            if (archetype === "suv-4door") {
                assert.ok(
                    (unpacked.shape?.rearLenM ?? 1) < (unpacked.shape?.cabLenM ?? 0) * 0.35,
                    "unpacked suv-4door gene keeps tall-rear SUV cabin proportion",
                );
            }
            if (archetype === "car-2door-trunk") {
                const jetCar = compileKolmogorovCarBundle(gene);
                assert.ok(jetCar.propellers.length > 0, "thruster bit-31 car should emit propellers");
                assert.equal(jetCar.flightTune?.controlMode, "6DOF");
            }
        }

        const ship = getArchetype("space/spacecraft").build({ spanM: 3.48 * 1.1, lengthM: 3.7 * 1.05 });
        assert.equal(ship.wheels.length, 0);
        assert.equal(ship.propellers.length, 2);
        assert.equal(ship.flightTune?.controlMode, "6DOF");
    });

    it("trains CarStencil, samples deterministic pinned-dimension recipes, and compiles recipe bundles", () => {
        const suvCorpus = [
            { archetype: "suv-4door", lengthM: 4.82, widthM: 1.92, roofY: 1.82, engineHp: 325 },
            { archetype: "suv-4door", lengthM: 4.95, widthM: 1.96, roofY: 1.85, engineHp: 360 },
            { archetype: "suv-4door", lengthM: 4.74, widthM: 1.90, roofY: 1.80, engineHp: 295 },
        ];
        const stencil = trainCarStencil("suv-4door", suvCorpus);
        const a = sampleCarStencil(stencil, 42, { lengthM: 4.88, widthM: 1.94 });
        const b = sampleCarStencil(stencil, 42, { lengthM: 4.88, widthM: 1.94 });
        assert.deepEqual(a, b, "sampleCarStencil with identical seed must be deterministic");
        assert.equal(a.archetype, "suv-4door");
        assert.ok(Math.abs((a.lengthM ?? 0) - 4.88) < 1e-6);
        assert.ok(Math.abs((a.widthM ?? 0) - 1.94) < 1e-6);
        assert.ok(
            Math.abs((a.hoodLenM ?? 0) + (a.cabLenM ?? 0) + (a.rearLenM ?? 0) - 4.88) < 1e-3,
            "pinned lengthM must rescale hoodLenM + cabLenM + rearLenM consistently",
        );

        const edited = editCarDimensions(a, { lengthM: 5.04, roofY: 1.86 });
        assert.ok(Math.abs((edited.lengthM ?? 0) - 5.04) < 1e-6);
        assert.ok(
            Math.abs((edited.hoodLenM ?? 0) + (edited.cabLenM ?? 0) + (edited.rearLenM ?? 0) - 5.04) < 1e-3,
        );

        const bundle = compileKolmogorovRecipeBundle(edited);
        assert.equal(bundle.wheels.length, 4);
    });
});
