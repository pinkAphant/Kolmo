import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { assertSceneIdentityWorldScale, disposeKhrBundle } from '@khr3/core';
import { resolveVehicleSockets } from '../src/ecs/actions.ts';
import {
  ARCHETYPE_SPECS,
  DEFAULT_LOADOUT,
  buildProceduralVehicle,
  compileAircraftBundle,
  exportAircraftGlb,
  exportVehicleGlb,
  quantizeRgb555BayerByte,
  validateFlightKhrBuffer,
  type VehicleArchetypeId,
} from '../src/aircraft/index.ts';

const ARCHETYPES: readonly VehicleArchetypeId[] = [
  'helicopter',
  'quad-drone',
  'prop-plane',
  'supersonic-jet',
  'starfighter',
  'jetpack',
];

interface WorldTri {
  meshName: string;
  meshUuid: string;
  doubleSided: boolean;
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  normal: THREE.Vector3;
  planeD: number;
  area: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

type Pt2 = [number, number];

function polygonArea2D(poly: Pt2[]): number {
  if (poly.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i]!;
    const [x1, y1] = poly[(i + 1) % poly.length]!;
    s += x0 * y1 - x1 * y0;
  }
  return Math.abs(s) * 0.5;
}

function triangleOverlapArea2D(t1: [Pt2, Pt2, Pt2], t2: [Pt2, Pt2, Pt2]): number {
  const ensureCcw = (tri: [Pt2, Pt2, Pt2]): Pt2[] => {
    const [[x0, y0], [x1, y1], [x2, y2]] = tri;
    const cross = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    return cross >= 0 ? [tri[0], tri[1], tri[2]] : [tri[0], tri[2], tri[1]];
  };

  let poly = ensureCcw(t1);
  const clip = ensureCcw(t2);

  for (let i = 0; i < 3; i++) {
    const [ax, ay] = clip[i]!;
    const [bx, by] = clip[(i + 1) % 3]!;
    const ex = bx - ax;
    const ey = by - ay;

    const inside = (p: Pt2): boolean => ex * (p[1] - ay) - ey * (p[0] - ax) >= -1e-9;
    const intersect = (s: Pt2, e: Pt2): Pt2 => {
      const dx = e[0] - s[0];
      const dy = e[1] - s[1];
      const denom = ex * dy - ey * dx;
      if (Math.abs(denom) < 1e-12) return e;
      const t = (ex * (ay - s[1]) - ey * (ax - s[0])) / denom;
      return [s[0] + t * dx, s[1] + t * dy];
    };

    const next: Pt2[] = [];
    for (let j = 0; j < poly.length; j++) {
      const cur = poly[j]!;
      const prev = poly[(j + poly.length - 1) % poly.length]!;
      const curIn = inside(cur);
      const prevIn = inside(prev);
      if (curIn) {
        if (!prevIn) next.push(intersect(prev, cur));
        next.push(cur);
      } else if (prevIn) {
        next.push(intersect(prev, cur));
      }
    }
    poly = next;
    if (poly.length < 3) return 0;
  }

  return polygonArea2D(poly);
}

function isObjectVisible(obj: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function collectWorldTriangles(root: THREE.Object3D): WorldTri[] {
  root.updateMatrixWorld(true);
  const tris: WorldTri[] = [];
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !isObjectVisible(obj)) return;
    const geo = obj.geometry;
    const pos = geo?.attributes.position;
    if (!pos) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const doubleSided = mats.some((m) => m && m.side === THREE.DoubleSide);
    const idx = geo.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      const a = new THREE.Vector3(pos.getX(i0), pos.getY(i0), pos.getZ(i0)).applyMatrix4(obj.matrixWorld);
      const b = new THREE.Vector3(pos.getX(i1), pos.getY(i1), pos.getZ(i1)).applyMatrix4(obj.matrixWorld);
      const c = new THREE.Vector3(pos.getX(i2), pos.getY(i2), pos.getZ(i2)).applyMatrix4(obj.matrixWorld);

      e1.subVectors(b, a);
      e2.subVectors(c, a);
      const cross = new THREE.Vector3().crossVectors(e1, e2);
      const area = cross.length() * 0.5;
      if (area < 1e-7) continue;

      const normal = cross.normalize();
      const planeD = normal.dot(a);

      tris.push({
        meshName: obj.name || 'unnamed_mesh',
        meshUuid: obj.uuid,
        doubleSided,
        a,
        b,
        c,
        normal,
        planeD,
        area,
        minX: Math.min(a.x, b.x, c.x),
        minY: Math.min(a.y, b.y, c.y),
        minZ: Math.min(a.z, b.z, c.z),
        maxX: Math.max(a.x, b.x, c.x),
        maxY: Math.max(a.y, b.y, c.y),
        maxZ: Math.max(a.z, b.z, c.z),
      });
    }
  });

  return tris;
}

function findCoplanarOverlaps(tris: WorldTri[]): string[] {
  const PLANE_EPS = 0.0015;
  const AREA_EPS = 2.5e-5;
  const pairOverlaps = new Map<string, { area: number; sampleZ: number; normal: string }>();

  const uAxis = new THREE.Vector3();
  const vAxis = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  for (let i = 0; i < tris.length; i++) {
    const t1 = tris[i]!;
    for (let j = i + 1; j < tris.length; j++) {
      const t2 = tris[j]!;

      if (
        t1.maxX + PLANE_EPS < t2.minX || t2.maxX + PLANE_EPS < t1.minX ||
        t1.maxY + PLANE_EPS < t2.minY || t2.maxY + PLANE_EPS < t1.minY ||
        t1.maxZ + PLANE_EPS < t2.minZ || t2.maxZ + PLANE_EPS < t1.minZ
      ) {
        continue;
      }

      const ndot = t1.normal.dot(t2.normal);
      const sameFacing = ndot > 0.992;
      const anyDoubleSidedParallel = (t1.doubleSided || t2.doubleSided) && Math.abs(ndot) > 0.992;
      if (!sameFacing && !anyDoubleSidedParallel) continue;

      if (
        Math.abs(t1.normal.dot(t2.a) - t1.planeD) > PLANE_EPS ||
        Math.abs(t1.normal.dot(t2.b) - t1.planeD) > PLANE_EPS ||
        Math.abs(t1.normal.dot(t2.c) - t1.planeD) > PLANE_EPS
      ) {
        continue;
      }

      if (Math.abs(t1.normal.x) < 0.8) {
        uAxis.set(1, 0, 0);
      } else {
        uAxis.set(0, 1, 0);
      }
      uAxis.addScaledVector(t1.normal, -uAxis.dot(t1.normal)).normalize();
      vAxis.crossVectors(t1.normal, uAxis).normalize();

      const proj = (p: THREE.Vector3): Pt2 => {
        tmp.subVectors(p, t1.a);
        return [tmp.dot(uAxis), tmp.dot(vAxis)];
      };

      const overlap = triangleOverlapArea2D(
        [proj(t1.a), proj(t1.b), proj(t1.c)],
        [proj(t2.a), proj(t2.b), proj(t2.c)]
      );

      if (overlap > AREA_EPS) {
        const names = [t1.meshName, t2.meshName].sort();
        const key = t1.meshUuid === t2.meshUuid
          ? `SELF:${t1.meshName}`
          : `${names[0]} <-> ${names[1]}`;
        const prev = pairOverlaps.get(key);
        pairOverlaps.set(key, {
          area: (prev?.area ?? 0) + overlap,
          sampleZ: Number(((t1.a.z + t1.b.z + t1.c.z) / 3).toFixed(3)),
          normal: `(${t1.normal.x.toFixed(2)},${t1.normal.y.toFixed(2)},${t1.normal.z.toFixed(2)})`,
        });
      }
    }
  }

  return Array.from(pairOverlaps.entries()).map(
    ([pair, info]) => `${pair} [overlap=${(info.area * 1e4).toFixed(2)} cm^2 @ z=${info.sampleZ}, n=${info.normal}]`
  );
}

test('RGB555 4x4 Bayer quantizer maps endpoints cleanly to 5-bit expanded bytes', () => {
  assert.deepEqual(Object.keys(ARCHETYPE_SPECS).sort(), [...ARCHETYPES].sort());
  assert.equal(exportAircraftGlb, exportVehicleGlb);
  assert.equal(typeof validateFlightKhrBuffer, 'function');

  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      assert.equal(quantizeRgb555BayerByte(0, x, y, 1.0), 0);
      assert.equal(quantizeRgb555BayerByte(1, x, y, 1.0), 255);
      const mid = quantizeRgb555BayerByte(0.5, x, y, 1.0);
      const q5 = mid >> 3;
      assert.equal(mid, (q5 << 3) | (q5 >> 2));
    }
  }
});

test('compileAircraftBundle defaults to DEFAULT_LOADOUT archetype and builds a mountable [1,1,1] SI bundle across all 6 archetypes', () => {
  const defaultBundle = compileAircraftBundle();
  assertSceneIdentityWorldScale(defaultBundle.scene);
  assert.ok(defaultBundle.bodies.length >= 1);
  assert.ok(defaultBundle.totalDynamicMass > 0);
  disposeKhrBundle(defaultBundle);

  for (const archetype of ARCHETYPES) {
    const bundle = compileAircraftBundle(archetype, { finish: 'factory-gloss' });
    try {
      assertSceneIdentityWorldScale(bundle.scene);

      // Verify flatShading: true on all non-glass opaque materials
      let opaqueMaterialCount = 0;
      bundle.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat || mat.transparent) continue;
          if ('flatShading' in mat) {
            opaqueMaterialCount++;
            assert.equal(
              (mat as THREE.MeshStandardMaterial).flatShading,
              true,
              `${archetype}/${obj.name} opaque material "${mat.name}" must enforce flatShading: true`
            );
          }
        }
      });
      assert.ok(opaqueMaterialCount > 0, `${archetype} expected opaque materials`);

      // Verify canonical pilot seat & exit sockets in both bundle.sockets and bundle.socketPoses
      for (const socketKey of ['Socket_DriverSeat', 'driverSeat', 'Socket_DriverExit', 'driverExit'] as const) {
        const pos = bundle.sockets[socketKey];
        const pose = bundle.socketPoses[socketKey];
        assert.ok(pos && pos.length === 3 && pos.every(Number.isFinite), `${archetype} missing sockets.${socketKey}`);
        assert.ok(pose && pose.position.every(Number.isFinite), `${archetype} missing socketPoses.${socketKey}`);
        assert.deepEqual(pose.position, pos, `${archetype} socketPoses.${socketKey} position mismatch`);
      }

      const resolvedSockets = resolveVehicleSockets(bundle);
      assert.equal(resolvedSockets.seatOffset.length, 3);
      assert.equal(resolvedSockets.exitOffset.length, 3);

      // Verify bodies, mass, CoM, propellers, wheels, and flightTune / droneTune
      assert.ok(bundle.bodies.length >= 1, `${archetype} must have at least chassis body`);
      assert.ok(
        Number.isFinite(bundle.totalDynamicMass) && bundle.totalDynamicMass > 50,
        `${archetype} invalid totalDynamicMass ${bundle.totalDynamicMass}`
      );
      assert.ok(
        bundle.centerOfMass.length === 3 && bundle.centerOfMass.every(Number.isFinite),
        `${archetype} invalid centerOfMass`
      );
      assert.ok(bundle.propellers.length >= 1, `${archetype} expected propellers/thrusters`);

      if (archetype === 'quad-drone' || archetype === 'jetpack') {
        assert.equal(bundle.wheels.length, 0, `${archetype} must be wheel-free`);
      } else {
        assert.ok(bundle.wheels.length >= 3, `${archetype} expected landing gear wheels`);
      }

      if (archetype === 'helicopter' || archetype === 'quad-drone') {
        assert.ok(bundle.droneTune, `${archetype} expected droneTune`);
      } else {
        assert.ok(bundle.flightTune, `${archetype} expected flightTune`);
      }
    } finally {
      disposeKhrBundle(bundle);
    }
  }
});

for (const archetype of ARCHETYPES) {
  test(`CAD quality, triangle budget, zero Z-fighting, & GLB export: ${archetype}`, async () => {
    const rig = buildProceduralVehicle({
      ...DEFAULT_LOADOUT,
      archetype,
    });

    let meshCount = 0;
    let totalTris = 0;
    rig.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      meshCount++;
      const pos = obj.geometry.attributes.position;
      assert.ok(pos && pos.count > 0, `${archetype}/${obj.name} missing position attribute`);
      const idx = obj.geometry.index;
      totalTris += idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      for (let i = 0; i < pos.count; i++) {
        assert.ok(
          Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)),
          `${archetype}/${obj.name} has non-finite vertex at ${i}`
        );
      }
      assert.ok(obj.geometry.attributes._cadBary, `${archetype}/${obj.name} missing _cadBary`);
      assert.ok(obj.geometry.attributes._cadEdge, `${archetype}/${obj.name} missing _cadEdge`);
    });
    assert.ok(meshCount >= 14, `Expected modular click-clack parts (>=14 meshes) on ${archetype}, got ${meshCount}`);
    assert.ok(
      totalTris >= 2200 && totalTris <= 11000,
      `Expected ${archetype} totalTris in [2200, 11000], got ${totalTris}`
    );

    const worldTris = collectWorldTriangles(rig.root);
    const overlaps = findCoplanarOverlaps(worldTris);
    assert.deepEqual(
      overlaps,
      [],
      `Coplanar Z-fighting triangles detected in ${archetype}:\n  ${overlaps.join('\n  ')}`
    );

    if (archetype === 'helicopter') {
      const mast = rig.root.getObjectByName('rotor_mast');
      const mainRotor = rig.thrusters.find((t) => t.name === 'main_rotor');
      assert.ok(mast && mainRotor, 'Helicopter must have rotor_mast and main_rotor');
      const mastBox = new THREE.Box3().setFromObject(mast);
      assert.ok(
        Math.abs(mastBox.max.y - mainRotor.position[1]) < 0.002,
        `Helicopter rotor_mast top (${mastBox.max.y}) must meet main_rotor Y (${mainRotor.position[1]})`
      );
    }

    const floorPan = rig.root.getObjectByName('cockpit_floor_pan');
    if (floorPan) {
      const floorBox = new THREE.Box3().setFromObject(floorPan);
      const hullObj =
        rig.root.getObjectByName('cabin_belly_tub') ??
        rig.root.getObjectByName('cabin_lower_tub') ??
        rig.root.getObjectByName('jet_heatshield_undertray') ??
        rig.root.getObjectByName('starfighter_core_hull');
      assert.ok(hullObj, `${archetype} has cockpit_floor_pan without primary belly hull`);
      const hullBox = new THREE.Box3().setFromObject(hullObj);
      assert.ok(
        floorBox.min.y >= hullBox.min.y + 0.02,
        `${archetype} cockpit_floor_pan bottom (${floorBox.min.y.toFixed(3)}) protrudes below hull belly (${hullBox.min.y.toFixed(3)})`
      );
    }

    // Watertight hull strip-coverage audit: every craft uses one unified hull & every (station, strip 0..11) quad is extracted once
    assert.ok(rig.hulls, `${archetype} missing hulls array`);
    assert.equal(
      rig.hulls.length,
      1,
      `${archetype} must use a single unified IndexedCraftHull so seams share exact vertices, got ${rig.hulls.length}`
    );
    for (const h of rig.hulls) {
      const cov = h.getCoverageReport();
      assert.deepEqual(
        cov.missing,
        [],
        `${archetype}/${cov.hullLabel} has missing watertight hull quads: ${cov.missing.map((m) => `s${m.s}:strip${m.strip}`).join(', ')}`
      );
      assert.deepEqual(
        cov.duplicated,
        [],
        `${archetype}/${cov.hullLabel} has duplicated hull quads: ${cov.duplicated.map((d) => `s${d.s}:strip${d.strip}(${d.panels.join('+')})`).join(', ')}`
      );
    }

    // Helicopter retains ground-handling skid casters with mount brackets; quad-drone and jetpack are wheel-free
    if (archetype === 'helicopter') {
      for (const tag of ['fl', 'fr', 'rl', 'rr']) {
        assert.ok(
          rig.root.getObjectByName(`heli_caster_mount_${tag}`),
          `helicopter missing skid caster mount bracket heli_caster_mount_${tag}`
        );
      }
      assert.ok(rig.root.getObjectByName('cabin_pylon_bay'), 'helicopter missing flat cabin_pylon_bay behind doors');
      assert.ok(rig.root.getObjectByName('cabin_aft_firewall'), 'helicopter missing cabin_aft_firewall');
    }
    if (archetype === 'quad-drone' || archetype === 'jetpack') {
      assert.equal(rig.wheels.length, 0, `${archetype} should not have wheels, got ${rig.wheels.length}`);
    }
    if (archetype === 'prop-plane') {
      assert.ok(rig.root.getObjectByName('engine_firewall'), 'prop-plane missing engine_firewall');
      assert.ok(rig.root.getObjectByName('cabin_tail_firewall'), 'prop-plane missing cabin_tail_firewall');
      assert.ok(rig.root.getObjectByName('cockpit_riser_step_1'), 'prop-plane missing stepped seat riser');
    }
    if (archetype === 'starfighter') {
      assert.ok(rig.root.getObjectByName('sf_cockpit_aft_firewall'), 'starfighter missing sf_cockpit_aft_firewall');
    }
    if (archetype === 'supersonic-jet') {
      assert.ok(rig.root.getObjectByName('jet_cockpit_aft_firewall'), 'supersonic-jet missing jet_cockpit_aft_firewall');
    }

    // Zero Rapier collider overlap between chassis boxes and hinged/breakaway joint boxes
    rig.root.updateMatrixWorld(true);
    const colliderBoxes = (rig.chassisColliders.length > 0
      ? rig.chassisColliders
      : [{ name: 'Chassis_Col', center: rig.chassisBoxCenter, size: rig.chassisBoxSize }]
    ).map((c) => ({
      name: c.name,
      box: new THREE.Box3(
        new THREE.Vector3(c.center[0] - c.size[0] * 0.5, c.center[1] - c.size[1] * 0.5, c.center[2] - c.size[2] * 0.5),
        new THREE.Vector3(c.center[0] + c.size[0] * 0.5, c.center[1] + c.size[1] * 0.5, c.center[2] + c.size[2] * 0.5)
      ),
    }));

    const jointBoxes: { name: string; box: THREE.Box3 }[] = [];
    for (const j of rig.joints) {
      const obj = rig.root.getObjectByName(j.nodeName);
      if (!obj) continue;
      const inv = obj.matrixWorld.clone().invert();
      const lb = new THREE.Box3();
      const v = new THREE.Vector3();
      const rel = new THREE.Matrix4();
      obj.traverse((ch) => {
        if (!(ch instanceof THREE.Mesh) || !ch.geometry) return;
        const pos = ch.geometry.attributes.position;
        if (!pos) return;
        rel.multiplyMatrices(inv, ch.matrixWorld);
        for (let i = 0; i < pos.count; i++) lb.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(rel));
      });
      if (lb.isEmpty()) continue;
      const lc = lb.getCenter(new THREE.Vector3());
      const ls = lb.getSize(new THREE.Vector3());
      const sz = j.colliderSize ?? [Math.max(0.04, ls.x), Math.max(0.04, ls.y), Math.max(0.04, ls.z)];
      const wc = lc.clone().applyMatrix4(obj.matrixWorld);
      jointBoxes.push({
        name: j.nodeName,
        box: new THREE.Box3(
          new THREE.Vector3(wc.x - sz[0] * 0.5, wc.y - sz[1] * 0.5, wc.z - sz[2] * 0.5),
          new THREE.Vector3(wc.x + sz[0] * 0.5, wc.y + sz[1] * 0.5, wc.z + sz[2] * 0.5)
        ),
      });
    }

    const COLLIDER_MARGIN = 0.015;
    for (const c of colliderBoxes) {
      const expanded = c.box.clone().expandByScalar(COLLIDER_MARGIN);
      for (const j of jointBoxes) {
        assert.equal(
          expanded.intersectsBox(j.box),
          false,
          `${archetype} Rapier collider overlap (<15mm clearance): ${c.name} <-> ${j.name}`
        );
      }
    }
    for (let a = 0; a < jointBoxes.length; a++) {
      for (let b = a + 1; b < jointBoxes.length; b++) {
        assert.equal(
          jointBoxes[a]!.box.intersectsBox(jointBoxes[b]!.box),
          false,
          `${archetype} joint-to-joint Rapier collider overlap: ${jointBoxes[a]!.name} <-> ${jointBoxes[b]!.name}`
        );
      }
    }

    if (rig.wheels.length > 0) {
      const minWheelBottomY = Math.min(...rig.wheels.map((w) => w.position[1] - w.radius));
      const boxes = rig.chassisColliders.length > 0
        ? rig.chassisColliders
        : [{ name: 'chassis', center: rig.chassisBoxCenter, size: rig.chassisBoxSize }];
      const chassisMinY = Math.min(
        ...boxes.map((b) => b.center[1] - b.size[1] * 0.5)
      );
      assert.ok(
        chassisMinY - minWheelBottomY > 0.015,
        `${archetype} chassis collider bottom (${chassisMinY.toFixed(3)}) too close to wheel bottom (${minWheelBottomY.toFixed(3)})`
      );
    }

    // Export GLB and assert zero GLTFExporter texture/serialization warnings
    const exportWarnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      exportWarnings.push(args.map(String).join(' '));
    };
    let exported;
    try {
      exported = await exportVehicleGlb(rig);
    } finally {
      console.warn = origWarn;
    }
    assert.deepEqual(
      exportWarnings,
      [],
      `${archetype} GLB export emitted ${exportWarnings.length} warnings:\n  ${exportWarnings.slice(0, 6).join('\n  ')}`
    );
    assert.equal(
      exported.validation.valid,
      true,
      `GLB validation failed for ${archetype}: ${exported.validation.errors.join('; ')}`
    );
    rig.dispose();
  });
}
