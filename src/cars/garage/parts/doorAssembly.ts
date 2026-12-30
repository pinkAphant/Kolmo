import { boxMassProperties } from '@khr3/cad';
import * as THREE from 'three';
import { filletedPlate, finalizeGeometry, loftSections, qMm, type Vec3 } from '../../../cad/index.ts';
import type { HullPanelId, IndexedHull } from '../indexedHull.ts';
import { makeChamferBoxPart, r3, type VehicleBuildContext } from './buildContext.ts';

const channelOverlapM = 0.003;

/**
 * Builds a strictly vertical 0°-roll-down glass prism inset inside the door's actual window
 * opening in (Y, Z) and centered in the narrowest upper frame channel X so zero glass bar
 * ever pokes past the sloped/tumbled-home window frame on either side of the vehicle.
 */
function buildVerticalDoorGlassGeometry(
  hull: IndexedHull,
  glassId: HullPanelId,
  thicknessM: number,
  pivot: readonly [number, number, number],
  sideSign: 1 | -1,
): THREE.BufferGeometry | null {
  const xOuter = hull.doorGlassX[glassId];
  if (xOuter === undefined) return null;
  const tris: [number, number, number][] = [];
  for (let i = 0; i < hull.triangles.length; i++) {
    if (hull.faceTags[i] === glassId) tris.push(hull.triangles[i]!);
  }
  if (tris.length === 0) return null;

  // Expand the top and bottom at each station. Scaling about one shared
  // center can move the low end of a sloping header *down* out of its frame.
  const spans = new Map<number, [number, number]>();
  for (const tri of tris) {
    for (const vi of tri) {
      const [, y, z] = hull.positions[vi];
      const span = spans.get(z);
      if (!span) spans.set(z, [y, y]);
      else {
        span[0] = Math.min(span[0], y);
        span[1] = Math.max(span[1], y);
      }
    }
  }
  const minZ = Math.min(...spans.keys());
  const maxZ = Math.max(...spans.keys());
  const xInner = qMm(xOuter - sideSign * thicknessM);

  const directed = new Set<string>();
  for (const [a, b, c] of tris) {
    directed.add(`${a},${b}`);
    directed.add(`${b},${c}`);
    directed.add(`${c},${a}`);
  }

  const projectYZ = ([, y, z]: Vec3): [number, number] => {
    const [bottom, top] = spans.get(z)!;
    const dy = y === bottom ? -channelOverlapM : y === top ? channelOverlapM : 0;
    const dz = z === minZ ? -channelOverlapM : z === maxZ ? channelOverlapM : 0;
    return [qMm(y + dy), qMm(z + dz)];
  };

  const pos: number[] = [];
  const pushTri = (p0: Vec3, p1: Vec3, p2: Vec3) => {
    pos.push(
      p0[0] - pivot[0], p0[1] - pivot[1], p0[2] - pivot[2],
      p1[0] - pivot[0], p1[1] - pivot[1], p1[2] - pivot[2],
      p2[0] - pivot[0], p2[1] - pivot[1], p2[2] - pivot[2],
    );
  };

  for (const [a, b, c] of tris) {
    const [ya, za] = projectYZ(hull.positions[a]!);
    const [yb, zb] = projectYZ(hull.positions[b]!);
    const [yc, zc] = projectYZ(hull.positions[c]!);

    const oa: Vec3 = [xOuter, ya, za];
    const ob: Vec3 = [xOuter, yb, zb];
    const oc: Vec3 = [xOuter, yc, zc];
    const ia: Vec3 = [xInner, ya, za];
    const ib: Vec3 = [xInner, yb, zb];
    const ic: Vec3 = [xInner, yc, zc];

    pushTri(oa, ob, oc);
    pushTri(ia, ic, ib);

    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      if (directed.has(`${v},${u}`)) continue;
      const [yu, zu] = projectYZ(hull.positions[u]!);
      const [yv, zv] = projectYZ(hull.positions[v]!);
      const ou: Vec3 = [xOuter, yu, zu];
      const ov: Vec3 = [xOuter, yv, zv];
      const iu: Vec3 = [xInner, yu, zu];
      const iv: Vec3 = [xInner, yv, zv];
      pushTri(ov, ou, iu);
      pushTri(ov, iu, iv);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return finalizeGeometry(geo, { flatShading: true });
}

/**
 * Builds front revolute doors (with surface-mounted outboard mirrors), rear revolute doors,
 * minivan 2-stage sliding doors, and 0°-vertical roll-down window assemblies.
 */
export function buildDoorAssemblies(ctx: VehicleBuildContext): void {
  const {
    loadout, grid, hull, surface, mats, flatShading, chassisGroup, joints,
    wallT, glassT, isMinivan, hasRearRevoluteDoors,
    registerPart, buildHullPanelMesh, makeSocket,
  } = ctx;
  const { ySill, beltY, roofY, xOut } = grid;
  const planes = hull.planes;

  const attachDoorWindowMesh = (
    doorGroup: THREE.Group,
    side: string,
    glassMesh: THREE.Mesh,
    center: [number, number, number],
  ): void => {
    const name = `window_${side}`;
    const windowGroup = new THREE.Group();
    windowGroup.name = name;
    glassMesh.geometry.computeBoundingBox();
    const bounds = glassMesh.geometry.boundingBox!;
    const size = bounds.getSize(new THREE.Vector3()).toArray();
    const origin = bounds.getCenter(new THREE.Vector3());
    // All limits use the same chassis frame, including the raised sliding-door pivot.
    const pivot = doorGroup.localToWorld(new THREE.Vector3());
    chassisGroup.worldToLocal(pivot);
    const z0 = bounds.min.z + pivot.z;
    const z1 = bounds.max.z + pivot.z;
    let pocketFloor = ySill;
    for (const { cz, cy, r } of hull.arches) {
      const dz = THREE.MathUtils.clamp(cz, z0, z1) - cz;
      if (Math.abs(dz) <= r) pocketFloor = Math.max(pocketFloor, cy + Math.sqrt(r*r - dz*dz));
    }
    const fullDrop = bounds.max.y + pivot.y - beltY + glassT;
    const available = bounds.min.y + pivot.y - pocketFloor - wallT;
    const travel = Math.max(0, Math.min(fullDrop, available));
    windowGroup.userData.windowPocket = { fullDrop, available, pocketFloor, clearance: wallT, travel };
    windowGroup.position.copy(origin);
    glassMesh.position.copy(origin).negate();
    windowGroup.add(glassMesh);
    doorGroup.add(windowGroup);
    const density = loadout.glassDensity ?? 2500;
    const {mass} = boxMassProperties(size,density);
    registerPart(name, windowGroup, mass, center, true);
    joints.push({
      nodeName: name, connectedNodeName: doorGroup.name, role: 'glass',
      kind: travel > 0 ? 'prismatic' : 'fixed', axis: [0,-1,0], limits: [0,travel],
      // Acceleration drive: g/k gives 3.9 mm static sag, 2√k gives critical damping.
      stiffness: 2500, damping: 100, massKg: mass, density, colliderSize: size,
      breakawayImpulseNs: 0,
    });
  };

  const makeDoorVerticalGlass = (
    meshName: string,
    glassId: HullPanelId,
    s: 1 | -1,
    pivot: Vec3,
  ): THREE.Mesh | null => {
    const geo = buildVerticalDoorGlassGeometry(hull, glassId, glassT, pivot, s);
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mats.glass);
    mesh.name = meshName;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  };

  const doorFrontMat = mats.panel('door_front');
  const buildFlushDoorHandle = (
    name: string,
    socketName: string,
    hx: number,
    hy: number,
    hz: number,
    piv: Vec3,
    s: 1 | -1,
  ): THREE.Group => {
    const hg = new THREE.Group();
    hg.name = name;
    hg.position.set(hx - piv[0], hy - piv[1], hz - piv[2]);
    hg.add(
      filletedPlate(`${name}_cup`, [0.006, 0.030, 0.118], [s * 0.002, 0, 0], mats.trim, 0.35, flatShading),
      filletedPlate(`${name}_bar`, [0.014, 0.015, 0.106], [s * 0.010, 0.002, 0], mats.trim, 0.4, flatShading),
      makeSocket(socketName, [s > 0 ? 0.052 : -0.052, 0, 0]),
    );
    return hg;
  };

  // Front Doors (`door_fl`, `door_fr`)
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const doorId = s > 0 ? 'door_fl' : 'door_fr';
    const glassId = s > 0 ? 'glass_door_fl' : 'glass_door_fr';
    const piv: Vec3 = [s * xOut, ySill, planes.zCowl];
    const doorGroup = new THREE.Group();
    doorGroup.name = `door_${side}`;
    doorGroup.position.set(piv[0], piv[1], piv[2]);

    const panelMesh = buildHullPanelMesh(`door_panel_${side}`, doorId, doorFrontMat, piv);
    if (panelMesh) doorGroup.add(panelMesh);

    const doorMidZ = (planes.zCowl + planes.zDoorRear) * 0.5;
    const handleZ = planes.zDoorRear + 0.11;
    const handleY = beltY - 0.052;
    const handleX = s * surface.wallXAt(handleZ, handleY);
    doorGroup.add(
      buildFlushDoorHandle(`door_handle_${side}`, `IK_DoorHandle_${side.toUpperCase()}`, handleX, handleY, handleZ, piv, s),
      makeSocket(`Socket_Latch_Door${side.toUpperCase()}`, [handleX - s * (wallT * 0.5) - piv[0], handleY - piv[1], planes.zDoorRear + 0.015 - piv[2]]),
    );

    // Swept corner-sail aerodynamic side mirror mounted near the front beltline corner
    const mw = loadout.mirrorStyle === 'tow' ? 0.21 : loadout.mirrorStyle === 'aero' ? 0.145 : 0.168;
    const mh = loadout.mirrorStyle === 'tow' ? 0.165 : 0.105;
    const mirrorDepth = 0.088;
    const zMirror = Math.max(planes.zDoorRear + 0.18, planes.zCowl - 0.10);
    const yMirrorBase = beltY - 0.022;
    // Anchor to the triangulated door in hinge-local coordinates.
    const ray = new THREE.Raycaster(new THREE.Vector3(s, yMirrorBase - piv[1], zMirror - piv[2]), new THREE.Vector3(-s, 0, 0));
    const hit = panelMesh && ray.intersectObject(panelMesh, false)[0];
    const skinX = hit ? hit.point.x + piv[0] : s * surface.wallXAt(zMirror, yMirrorBase);
    const stalkLen = loadout.mirrorStyle === 'tow' ? 0.072 : 0.042;

    const mg = new THREE.Group();
    mg.name = `mirror_${side}`;
    mg.position.set(skinX - piv[0], yMirrorBase - piv[1], zMirror - piv[2]);
    mg.rotation.y = s * -0.16;

    const sail = loftSections(
      `mirror_stalk_${side}`,
      { z: -mirrorDepth * 0.52, yBot: -0.008, yTop: mh * 0.42, halfWBot: stalkLen * 0.5 + 0.019, halfWTop: stalkLen * 0.5 + 0.024 },
      { z: 0.018, yBot: 0.0, yTop: mh * 0.22, halfWBot: stalkLen * 0.5 + 0.007, halfWTop: stalkLen * 0.5 + 0.004 },
      mats.trim,
      flatShading,
    );
    sail.position.x = s * (stalkLen * 0.54);

    const housingCenterX = s * (stalkLen + mw * 0.45);
    const housing = loftSections(
      `mirror_housing_${side}`,
      { z: -mirrorDepth, yBot: 0.006, yTop: mh, halfWBot: mw * 0.46, halfWTop: mw * 0.49 },
      { z: -0.008, yBot: mh * 0.22, yTop: mh * 0.86, halfWBot: mw * 0.34, halfWTop: mw * 0.30 },
      doorFrontMat,
      flatShading,
    );
    housing.position.x = housingCenterX;
    mg.add(
      sail,
      housing,
      filletedPlate(
        `mirror_bezel_${side}`,
        [mw * 0.90, mh * 0.88, 0.006],
        [housingCenterX, mh * 0.52, -mirrorDepth - 0.001],
        mats.trim,
        0.26,
        flatShading,
      ),
      filletedPlate(
        `mirror_plane_${side}`,
        [mw * 0.80, mh * 0.76, 0.005],
        [housingCenterX, mh * 0.52, -mirrorDepth - 0.004],
        mats.mirror,
        0.26,
        false,
      ),
    );
    doorGroup.add(mg);
    // Side mirror mass is already included in the parent articulated door body (22.5 + 1.8 = 24.3 kg); mark articulated to avoid chassis double-count.
    registerPart(`mirror_${side}`, mg, 1.8, [skinX + housingCenterX, yMirrorBase + mh * 0.5, zMirror - mirrorDepth * 0.5], true);

    chassisGroup.add(doorGroup);
    registerPart(`door_${side}`, doorGroup, 22.5, [s * xOut, (ySill + roofY) * 0.5, doorMidZ], true);
    joints.push({
      nodeName: `door_${side}`,
      connectedNodeName: 'Chassis',
      role: s > 0 ? 'door_fl' : 'door_fr',
      kind: 'revolute',
      axis: [0, 1, 0],
      limits: s > 0 ? [-1.18, 0] : [0, 1.18],
      stiffness: 140,
      damping: 26,
      massKg: 24.3,
      breakawayImpulseNs: 2400,
    });

    const glassMesh = makeDoorVerticalGlass(`door_glass_${side}`, glassId, s, piv);
    if (glassMesh) {
      attachDoorWindowMesh(doorGroup, side, glassMesh, [s * xOut, (beltY + roofY) * 0.5, doorMidZ]);
    }
  }

  // Rear Revolute Doors (`pickup-ext` 4D, `car-4door-trunk`, `suv-4door`)
  if (hasRearRevoluteDoors && planes.zRearDoorRear !== undefined) {
    const doorRearMat = mats.panel('door_rear');
    const zRearDoorFront = planes.zDoorRear;
    const zRearDoorBack = planes.zRearDoorRear;
    const rSpanZ = Math.max(0.28, zRearDoorFront - zRearDoorBack);
    const rMidZ = (zRearDoorFront + zRearDoorBack) * 0.5;
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'rl' : 'rr';
      const doorId = s > 0 ? 'door_rl' : 'door_rr';
      const glassId = s > 0 ? 'glass_door_rl' : 'glass_door_rr';
      const piv: Vec3 = [s * xOut, ySill, zRearDoorFront];
      const doorGroup = new THREE.Group();
      doorGroup.name = `door_${side}`;
      doorGroup.position.set(piv[0], piv[1], piv[2]);

      const panelMesh = buildHullPanelMesh(`door_panel_${side}`, doorId, doorRearMat, piv);
      if (panelMesh) doorGroup.add(panelMesh);
      const rHandleZ = zRearDoorBack + 0.11;
      const rHandleY = beltY - 0.052;
      const rHandleX = s * surface.wallXAt(rHandleZ, rHandleY);
      doorGroup.add(
        buildFlushDoorHandle(`door_handle_${side}`, `IK_DoorHandle_${side.toUpperCase()}`, rHandleX, rHandleY, rHandleZ, piv, s),
        makeSocket(`Socket_Latch_Door${side.toUpperCase()}`, [rHandleX - s * (wallT * 0.5) - piv[0], rHandleY - piv[1], zRearDoorBack + 0.015 - piv[2]]),
      );
      void rSpanZ;

      chassisGroup.add(doorGroup);
      registerPart(`door_${side}`, doorGroup, 19.5, [s * xOut, (ySill + roofY) * 0.5, rMidZ], true);
      joints.push({
        nodeName: `door_${side}`,
        connectedNodeName: 'Chassis',
        role: s > 0 ? 'door_rl' : 'door_rr',
        kind: 'revolute',
        axis: [0, 1, 0],
        limits: s > 0 ? [-1.18, 0] : [0, 1.18],
        stiffness: 140,
        damping: 26,
        massKg: 19.5,
        breakawayImpulseNs: 2400,
      });

      const glassMesh = makeDoorVerticalGlass(`door_glass_${side}`, glassId, s, piv);
      if (glassMesh) {
        attachDoorWindowMesh(doorGroup, side, glassMesh, [s * xOut, (beltY + roofY) * 0.5, rMidZ]);
      }
    }
  } else if (isMinivan && planes.zRearDoorRear !== undefined) {
    const doorSlideMat = mats.panel('door_slide');
    const zSlideFront = planes.zDoorRear;
    const zSlideBack = planes.zRearDoorRear;
    const slideSpanZ = Math.max(0.42, zSlideFront - zSlideBack);
    const slideMidZ = (zSlideFront + zSlideBack) * 0.5;
    const slideTravel = r3(Math.max(0.55, slideSpanZ * 0.88));
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'l' : 'r';
      const doorId = s > 0 ? 'door_rl' : 'door_rr';
      const glassId = s > 0 ? 'glass_door_rl' : 'glass_door_rr';
      const carrierName = `slide_carrier_${side}`;
      const slideName = `door_slide_${side}`;
      // The slide rail runs 60 mm below the belt line.
      const carrierPiv: Vec3 = [s * xOut, beltY - 0.06, zSlideBack];

      const carrierGroup = new THREE.Group();
      carrierGroup.name = carrierName;
      carrierGroup.position.set(carrierPiv[0], carrierPiv[1], carrierPiv[2]);
      const railSize: THREE.Vector3Tuple = [0.036, 0.045, 0.14];
      const rail = makeChamferBoxPart(`${carrierName}_rail`, railSize, [-s * 0.018, 0, 0], mats.trim, flatShading, 0.003);
      rail.userData.cadChassis = true;
      carrierGroup.add(rail);
      ctx.pieceColliders.set(rail.name, [{ shape: { type: 'box', size: railSize }, center: [0, 0, 0] }]);

      const doorGroup = new THREE.Group();
      doorGroup.name = slideName;
      const panelMesh = buildHullPanelMesh(`door_slide_panel_${side}`, doorId, doorSlideMat, carrierPiv);
      if (panelMesh) doorGroup.add(panelMesh);
      const sHandleZ = zSlideFront - 0.11;
      const sHandleY = beltY - 0.052;
      const sHandleX = s * surface.wallXAt(sHandleZ, sHandleY);
      doorGroup.add(
        buildFlushDoorHandle(`door_handle_slide_${side}`, `IK_DoorHandle_SLIDE_${side.toUpperCase()}`, sHandleX, sHandleY, sHandleZ, carrierPiv, s),
      );
      carrierGroup.add(doorGroup);
      chassisGroup.add(carrierGroup);

      registerPart(carrierName, carrierGroup, 3, carrierPiv, true);
      registerPart(slideName, doorGroup, 24, [s * xOut, (ySill + roofY) * 0.5, slideMidZ], true);
      joints.push(
        {
          nodeName: carrierName,
          connectedNodeName: 'Chassis',
          role: 'static_part',
          kind: 'prismatic',
          axis: [s, 0, 0],
          limits: [0, 0.09],
          stiffness: 90,
          damping: 18,
          massKg: 3,
          breakawayImpulseNs: 2200,
        },
        {
          nodeName: slideName,
          connectedNodeName: carrierName,
          role: s > 0 ? 'door_slide_l' : 'door_slide_r',
          kind: 'prismatic',
          axis: [0, 0, -1],
          limits: [0, slideTravel],
          stiffness: 65,
          damping: 14,
          massKg: 24,
          breakawayImpulseNs: 2400,
        },
      );

      const glassMesh = makeDoorVerticalGlass(`door_slide_glass_${side}`, glassId, s, carrierPiv);
      if (glassMesh) {
        attachDoorWindowMesh(doorGroup, `slide_${side}`, glassMesh, [s * xOut, (beltY + roofY) * 0.5, slideMidZ]);
      }
    }
  }
  void wallT;
}
