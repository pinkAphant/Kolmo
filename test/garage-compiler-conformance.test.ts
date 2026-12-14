import assert from 'node:assert/strict';
import test from 'node:test';
import { ATTACHED_PANEL_INTERACTION_GROUPS, GLB_MAGIC, disposeKhrBundle, loadKhrGlb } from '@khr3/core';
import { exportKhrBundleToGlb } from '../src/cars/compiler.ts';
import { disposeRigBundle, rigToKhrBundle } from '../src/cars/garage/rigBundle.ts';
import {
    formatKolmogorovGene,
    packKolmogorovGene,
    unpackKolmogorovGene,
} from '../src/cars/garage/vehicleBlueprint.ts';
import { buildProceduralVehicle } from '../src/cars/garage/vehicleBuilder.ts';
import {
    COMPILER_CONFORMANCE_CASES,
    createConformanceLoadout,
    fingerprintBundle,
    fingerprintVehicle,
} from './garage-compiler-fingerprint.ts';

function assertSemanticsClose(actual: unknown, expected: unknown, path = 'bundle'): void {
    if (typeof expected === 'number') {
        assert.ok(typeof actual === 'number', `${path} should be numeric`);
        const tolerance = 1e-5 * Math.max(1, Math.abs(expected));
        assert.ok(
            Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
            `${path}: expected ${expected}, got ${String(actual)} (tolerance ${tolerance})`,
        );
        return;
    }
    if (Array.isArray(expected)) {
        assert.ok(Array.isArray(actual), `${path} should be an array`);
        assert.equal(actual.length, expected.length, `${path} length`);
        for (let i = 0; i < expected.length; i++) assertSemanticsClose(actual[i], expected[i], `${path}[${i}]`);
        return;
    }
    if (expected && typeof expected === 'object') {
        assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${path} should be an object`);
        const actualObject = actual as Record<string, unknown>;
        const expectedObject = expected as Record<string, unknown>;
        assert.deepEqual(Object.keys(actualObject).sort(), Object.keys(expectedObject).sort(), `${path} keys`);
        for (const [key, value] of Object.entries(expectedObject)) {
            assertSemanticsClose(actualObject[key], value, `${path}.${key}`);
        }
        return;
    }
    assert.deepEqual(actual, expected, path);
}

for (const testCase of COMPILER_CONFORMANCE_CASES) {
    test(`compiler/export conformance: ${testCase.id}`, async () => {
        const loadout = createConformanceLoadout(testCase);
        const rig = buildProceduralVehicle(loadout);
        let native: ReturnType<typeof rigToKhrBundle> | undefined;
        let loaded: Awaited<ReturnType<typeof loadKhrGlb>> | undefined;
        try {
            native = rigToKhrBundle(rig);
            const actual = fingerprintVehicle(testCase.id, loadout, rig, native);
            assert.ok(native.totalDynamicMass > 400, `${testCase.id}: totalDynamicMass should be > 400 kg`);
            assert.ok(native.wheels.length >= 4, `${testCase.id}: expected >= 4 wheels`);
            for (const w of native.wheels) {
                assert.ok(w.radius > 0.15 && w.travel >= 0.14, `${testCase.id}: invalid wheel radius/travel`);
                assert.ok((w.springK ?? 0) > 0 && (w.dampingC ?? 0) > 0, `${testCase.id}: springK/dampingC must be > 0`);
            }
            const rigRepeat = buildProceduralVehicle(loadout);
            const nativeRepeat = rigToKhrBundle(rigRepeat);
            try {
                assert.deepEqual(actual, fingerprintVehicle(testCase.id, loadout, rigRepeat, nativeRepeat));
            } finally {
                disposeRigBundle(nativeRepeat);
                rigRepeat.dispose();
            }

            for (const body of native.bodies) {
                if (!body.joint) continue;
                for (const collider of body.colliders) {
                    assert.equal(collider.collisionGroups, ATTACHED_PANEL_INTERACTION_GROUPS);
                }
            }

            const gene = packKolmogorovGene(loadout);
            assert.equal(
                formatKolmogorovGene(packKolmogorovGene(unpackKolmogorovGene(gene, loadout))),
                formatKolmogorovGene(gene),
                'gene pack/unpack should be canonical',
            );
            assert.ok(rig.joints.some((joint) => joint.role.startsWith('door_')), 'preset should retain articulated doors');
            if (testCase.id === 'sand-hypercar') assert.equal(rig.thrusters.length, 2);
            if (testCase.id === 'minivan') {
                assert.ok(rig.joints.some((joint) => joint.role === 'door_slide_l' && joint.kind === 'prismatic'));
                assert.ok(rig.joints.some((joint) => joint.role === 'door_slide_r' && joint.kind === 'prismatic'));
            }

            const bytes = await exportKhrBundleToGlb(native);
            assert.equal(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true), GLB_MAGIC, 'export should be a GLB');

            loaded = await loadKhrGlb(bytes);
            assertSemanticsClose(fingerprintBundle(loaded), fingerprintBundle(native));
        } finally {
            if (loaded) disposeKhrBundle(loaded);
            if (native) disposeRigBundle(native);
            rig.dispose();
        }
    });
}
