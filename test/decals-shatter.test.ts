import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
    createPristineVehicleDamage,
    deformMeshPositionsDyadic,
    ratchetVehicleImpact,
} from "../src/index.ts";
import {
    DECAL_MAX_GRAZE_COS,
    DEFAULT_DECAL_MAX_SLOTS,
    DEFAULT_DECAL_MAX_TRIS,
    DecalRingMesh,
    KolmoDecalPool,
    createKolmoImpactDecalTexture,
    getOrAttachDecalRingMesh,
} from "../src/decals.ts";
import {
    GLASS_GASKET_CLING_M,
    GLASS_SHARD_THICKNESS_M,
    GlassShardPool,
    MAX_GLASS_CRACKS,
    applyLaminatedGlassShader,
    createLaminatedGlassUniforms,
    ensureMeterTangentUv2,
    fractureGlassPaneVoronoi,
    stampLaminatedGlassCrack,
} from "../src/shatter.ts";

test("DecalRingMesh: zero backface bleed on 20 mm thin double-sided door slab + grazing rejection + 64-slot ring", () => {
    // 20 mm (0.02 m) thin door slab: outer skin at z = +0.01 m, inner wall at z = -0.01 m
    const doorGeo = new THREE.BoxGeometry(1.0, 0.9, 0.02);
    const doorMesh = new THREE.Mesh(doorGeo, new THREE.MeshStandardMaterial());
    doorMesh.position.set(1.2, 0.8, 0.3);
    doorMesh.updateMatrixWorld(true);

    const ring = getOrAttachDecalRingMesh(doorMesh);
    assert.equal(ring.maxSlots, DEFAULT_DECAL_MAX_SLOTS);
    assert.equal(ring.maxTris, DEFAULT_DECAL_MAX_TRIS);
    assert.equal(ring.parent, doorMesh);
    assert.equal(ring.raycast({} as THREE.Raycaster, []), null);

    // Stamp with depthM = 0.25 m (12.5x thicker than the 20 mm door) on outer +Z face
    const hitWorld = new THREE.Vector3(1.2, 0.8, 0.31);
    const hitNormal = new THREE.Vector3(0, 0, 1);
    const ok = ring.stamp(doorMesh, hitWorld, hitNormal, { sizeM: 0.32, depthM: 0.25 });
    assert.equal(ok, true);
    assert.equal(ring.activeSlotCount, 1);
    assert.ok(ring.activeVertexCount >= 6);

    // Every stamped vertex must be on the +Z outer skin, never bleeding onto the -Z inner wall
    for (let i = 0; i < ring.activeVertexCount; i++) {
        const z = ring.positions[i * 3 + 2]!;
        const nz = ring.normals[i * 3 + 2]!;
        assert.ok(z > 0.005, `expected outer skin z > 0.005, got ${z}`);
        assert.ok(nz >= DECAL_MAX_GRAZE_COS, `expected front-facing normal nz >= ${DECAL_MAX_GRAZE_COS}, got ${nz}`);
    }

    // Grazing hit at 82 deg (> 75 deg limit) must be rejected
    const rad82 = (82 * Math.PI) / 180;
    const grazeNormal = new THREE.Vector3(Math.sin(rad82), 0, Math.cos(rad82));
    const grazed = ring.stamp(doorMesh, hitWorld, grazeNormal, { sizeM: 0.2, depthM: 0.1 });
    assert.equal(grazed, false);

    // Ring eviction caps at 64 slots
    for (let s = 0; s < 70; s++) {
        const xOff = ((s % 7) - 3) * 0.08;
        const yOff = (Math.floor(s / 7) % 5 - 2) * 0.08;
        ring.stamp(doorMesh, new THREE.Vector3(1.2 + xOff, 0.8 + yOff, 0.31), hitNormal, { sizeM: 0.12, depthM: 0.05 });
    }
    assert.equal(ring.activeSlotCount, 64);

    // Texture + KolmoDecalPool backwards-compatible API
    const tex = createKolmoImpactDecalTexture("#38bdf8");
    assert.equal(tex.image.width, 32);
    tex.dispose();
    const pool = new KolmoDecalPool(4);
    assert.equal(pool.stamp(doorMesh, hitWorld, hitNormal)?.parent, doorMesh);
    pool.dispose();
    doorGeo.dispose();
});

test("DecalRingMesh: exact barycentric decal refit after @khr3/core deformMeshPositionsDyadic", () => {
    const panelGeo = new THREE.BoxGeometry(1.6, 0.9, 0.6, 8, 4, 4);
    const posAttr = panelGeo.getAttribute("position") as THREE.BufferAttribute;
    const restPositions = new Float32Array(posAttr.array as Float32Array);

    const panelMesh = new THREE.Mesh(panelGeo, new THREE.MeshStandardMaterial());
    panelMesh.updateMatrixWorld(true);

    const ring = new DecalRingMesh();
    const ok = ring.stamp(
        panelMesh,
        new THREE.Vector3(0.0, 0.1, 0.3),
        new THREE.Vector3(0, 0, 1),
        { sizeM: 0.36, depthM: 0.2 },
    );
    assert.equal(ok, true);
    assert.ok(ring.activeVertexCount >= 6);

    const preDeformZ = new Float32Array(ring.activeVertexCount);
    for (let i = 0; i < ring.activeVertexCount; i++) {
        preDeformZ[i] = ring.positions[i * 3 + 2]!;
    }

    // Crumple front/side of the panel using @khr3/core dyadic deformation (placed at vehicle front crumple zone)
    const partPivot: readonly [number, number, number] = [0.0, 0.0, 1.85];
    let dmg = createPristineVehicleDamage(42);
    dmg = ratchetVehicleImpact(dmg, [0.58, 0.08, 2.05], [0, 0, -1], 15000);
    const moved = deformMeshPositionsDyadic(restPositions, posAttr.array as Float32Array, dmg, {
        partPivotInVehicle: partPivot,
    });
    assert.ok(moved > 0, "expected deformMeshPositionsDyadic to displace vertices");
    posAttr.needsUpdate = true;

    // Refit barycentrically anchored decals
    ring.refit(panelMesh);

    const deformedPos = posAttr.array as Float32Array;
    const idxArr = panelGeo.index ? (panelGeo.index.array as ArrayLike<number>) : null;
    let anyMoved = false;

    for (let j = 0; j < ring.activeVertexCount; j++) {
        const triIdx = ring.srcTriIndices[j]!;
        const i0 = (idxArr ? idxArr[triIdx * 3]! : triIdx * 3) * 3;
        const i1 = (idxArr ? idxArr[triIdx * 3 + 1]! : triIdx * 3 + 1) * 3;
        const i2 = (idxArr ? idxArr[triIdx * 3 + 2]! : triIdx * 3 + 2) * 3;

        const ax = deformedPos[i0]!, ay = deformedPos[i0 + 1]!, az = deformedPos[i0 + 2]!;
        const bx = deformedPos[i1]!, by = deformedPos[i1 + 1]!, bz = deformedPos[i1 + 2]!;
        const cx = deformedPos[i2]!, cy = deformedPos[i2 + 1]!, cz = deformedPos[i2 + 2]!;

        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const nLen = Math.hypot(nx, ny, nz);
        nx /= nLen; ny /= nLen; nz /= nLen;

        const l0 = ring.srcBarycentrics[j * 3]!;
        const l1 = ring.srcBarycentrics[j * 3 + 1]!;
        const l2 = ring.srcBarycentrics[j * 3 + 2]!;

        const ex = l0 * ax + l1 * bx + l2 * cx + ring.normalBiasM * nx;
        const ey = l0 * ay + l1 * by + l2 * cy + ring.normalBiasM * ny;
        const ez = l0 * az + l1 * bz + l2 * cz + ring.normalBiasM * nz;

        assert.ok(Math.abs(ring.positions[j * 3]! - ex) < 1e-6);
        assert.ok(Math.abs(ring.positions[j * 3 + 1]! - ey) < 1e-6);
        assert.ok(Math.abs(ring.positions[j * 3 + 2]! - ez) < 1e-6);

        if (Math.abs(ez - preDeformZ[j]!) > 1e-4) {
            anyMoved = true;
        }
    }
    assert.ok(anyMoved, "expected refitted decal vertices to follow crumpled mesh surface");

    ring.dispose();
    panelGeo.dispose();
});

test("Stage 1 laminated glass shader (uCracks[8]) & Stage 2 Voronoi pane area conservation + excludeRay shards", () => {
    // Stage 1: analytic crack uniforms + uv2 tangent generation
    const paneGeo = new THREE.PlaneGeometry(1.4, 0.72);
    const uv2 = ensureMeterTangentUv2(paneGeo);
    assert.equal(uv2.itemSize, 2);
    assert.equal(uv2.count, paneGeo.getAttribute("position").count);

    const glassMat = new THREE.MeshPhysicalMaterial({ color: 0xdbeafe, opacity: 0.45 });
    const uniforms = createLaminatedGlassUniforms();
    applyLaminatedGlassShader(glassMat, uniforms);
    assert.equal(uniforms.uCracks.value.length, MAX_GLASS_CRACKS);
    assert.equal(uniforms.uCrackCount.value, 0);

    const slot0 = stampLaminatedGlassCrack(uniforms, 0.12, -0.04, 0.32, 1.0);
    assert.equal(slot0, 0);
    assert.equal(uniforms.uCrackCount.value, 1);
    assert.equal(uniforms.uCracks.value[0]!.x, 0.12);
    assert.equal(uniforms.uCracks.value[0]!.z, 0.32);

    // Stage 2: exact half-plane perpendicular-bisector Voronoi pane fracture
    const res = fractureGlassPaneVoronoi({
        widthM: 1.4,
        heightM: 0.72,
        impactPoint: [0.12, -0.04],
        seedCount: 28,
        rngSeed: 1337,
    });

    assert.ok(Math.abs(res.domainAreaM2 - 1.4 * 0.72) < 1e-9);
    assert.ok(
        Math.abs(res.totalCellAreaM2 - res.domainAreaM2) < 1e-4,
        `Voronoi area mismatch: sum=${res.totalCellAreaM2} vs domain=${res.domainAreaM2}`,
    );
    assert.ok(res.gasketTeeth.length > 0, "expected 0.038 m perimeter gasket cling teeth");
    assert.ok(res.shards.length > 0, "expected extruded flying glass shards");
    assert.equal(GLASS_GASKET_CLING_M, 0.038);
    assert.equal(GLASS_SHARD_THICKNESS_M, 0.008);

    const shardPool = new GlassShardPool(32);
    for (const shard of res.shards) {
        assert.equal(shard.userData.ecctrl.excludeRay, true);
        assert.equal(shard.userData.ecctrl.excludeVehicleRay, true);
        assert.equal(shard.geometry.userData.ecctrl.excludeRay, true);
        assert.equal(shard.geometry.userData.ecctrl.excludeVehicleRay, true);

        shard.geometry.computeBoundingBox();
        const zSpan = shard.geometry.boundingBox!.max.z - shard.geometry.boundingBox!.min.z;
        assert.ok(Math.abs(zSpan - GLASS_SHARD_THICKNESS_M) < 1e-6, `expected 0.008 m shard thickness, got ${zSpan}`);

        const pooledMesh = shardPool.acquire(shard);
        assert.equal(pooledMesh.userData.ecctrl.excludeRay, true);
        assert.equal(pooledMesh.userData.ecctrl.excludeVehicleRay, true);
    }

    shardPool.dispose();
    glassMat.dispose();
    paneGeo.dispose();
});
