import { computeUnitFaceNormal } from '@khr3/cad/mesh';
import * as THREE from 'three';
import { makePlaneBasis3D, mirrorFacesX, type ShellFace, type Vec2, type Vec3 } from '@khr3/cad/mesh';
import { extrudeProfile, filletedPlate, loftSections, quadShellPart } from '../../../cad/meshSolids.ts';
import { stockChoice, stockClamp, stockMax, stockMin } from '../../../cad/solidRecorder.ts';
import { computePickupBedEnvelope, U, type PieceCollider, type StationGrid, type VehicleBuildContext } from './buildContext.ts';

/** One wheel well: arch crown plus the inner wall down to the sill. Left is mirrored for the right. */
function pushWheelWell(
  faces: ShellFace[],
  z0: number,
  z1: number,
  y0: number,
  y1: number,
  xInner0: number,
  xInner1: number,
  xOuter0: number,
  xOuter1: number,
  yWallBot: number,
): void {
  faces.push([
    [xInner0, y0, z0],
    [xOuter0, y0, z0],
    [xOuter1, y1, z1],
    [xInner1, y1, z1],
  ]);
  const eps = 1e-4;
  const up0 = y0 > yWallBot + eps;
  const up1 = y1 > yWallBot + eps;
  if (up0 && up1) {
    faces.push([
      [xInner0, yWallBot, z0],
      [xInner0, y0, z0],
      [xInner1, y1, z1],
      [xInner1, yWallBot, z1],
    ]);
  } else if (up1) {
    faces.push([
      [xInner0, yWallBot, z0],
      [xInner1, y1, z1],
      [xInner1, yWallBot, z1],
    ]);
  } else if (up0) {
    faces.push([
      [xInner0, yWallBot, z0],
      [xInner0, y0, z0],
      [xInner1, yWallBot, z1],
    ]);
  }
}

/** A single convex pan would span the wheel openings. Split at each width
 * discontinuity and concave turn, and use a box for every straight stretch. */

function buildUnifiedChassisStructures(
  ctx: VehicleBuildContext,
  g: StationGrid,
  hull: VehicleBuildContext['hull'],
  surface: VehicleBuildContext['surface'],
  isPickup: boolean,
  floorT: number,
  mat: THREE.Material,
  flatShading: boolean,
): THREE.Mesh[] {
  const { floorY, ySill, xWellIn, wallT } = g;
  const planes = hull.planes;
  const pickupBed = isPickup ? computePickupBedEnvelope(hull, surface) : null;
  const zStart = pickupBed ? (pickupBed.z0 + 0.006) : (planes.zRear + 0.006);
  const zEnd = (planes.zFront - 0.006);
  const xFloorEdge = (z: number): number => (stockMax(xWellIn + 0.02, surface.wallXAt(z, ySill) - wallT * 0.6));

  // The stops the stock drawing kept, in its order: the floor keeps its faces as dimensions move.
  const stations = hull.stations.length;
  const candidates = [zStart, ...hull.stations, ...(pickupBed ? pickupBed.stops.map((s) => s.z) : []), planes.zCabBack, planes.zCowl, zEnd];
  const picked: number[] = [];
  candidates.map((z, i) => ({ z, i }))
    .filter(({ z, i }) => (i < 1 || i > stations || (z > zStart + 0.001 && z < zEnd - 0.001)) && z >= zStart - 1e-5 && z <= zEnd + 1e-5)
    .sort((a, b) => a.z - b.z)
    .forEach(({ z, i }) => {
      if (picked.length === 0 || z - candidates[picked[picked.length - 1]!]! >= 0.001) picked.push(i);
      else if (Math.abs(z - zEnd) < 1e-5) picked[picked.length - 1] = i;
    });
  const zStops = stockChoice(picked).map(i => candidates[i]!);

  const skinPts = zStops.map((z) => ({ z, y: surface.bottomAt(z) }));
  const eps = 1e-4;
  const lifted = (y: number) => y > ySill + eps;

  const panSpans: [number, number, number, number][] = [];
  const floorCenterFaces: ShellFace[] = [];
  const floorSideFacesL: ShellFace[] = [];
  const archFacesL: ShellFace[] = [];

  for (let i = 0; i + 1 < skinPts.length; i++) {
    const p0 = skinPts[i]!;
    const p1 = skinPts[i + 1]!;
    if (stockChoice(p1.z - p0.z < eps)) continue;
    floorCenterFaces.push([
      [-xWellIn, floorY, p0.z],
      [xWellIn, floorY, p0.z],
      [xWellIn, floorY, p1.z],
      [-xWellIn, floorY, p1.z],
    ]);

    const up0 = stockChoice(lifted(p0.y));
    const up1 = stockChoice(lifted(p1.y));
    const xf0 = xFloorEdge(p0.z);
    const xf1 = xFloorEdge(p1.z);
    panSpans.push(!up0 && !up1 ? [p0.z, xf0, p1.z, xf1] : [p0.z, xWellIn, p1.z, xWellIn]);
    if (!up0 && !up1) {
      floorSideFacesL.push([
        [xWellIn, floorY, p0.z],
        [xf0, floorY, p0.z],
        [xf1, floorY, p1.z],
        [xWellIn, floorY, p1.z],
      ]);
      continue;
    }

    const yEdge0 = up0 ? p0.y : ySill;
    const yEdge1 = up1 ? p1.y : ySill;
    const underBed = pickupBed != null && stockChoice((p0.z + p1.z) * 0.5 < planes.zCabBack);
    const yOpen0 = (stockMin(g.beltY - wallT - 0.004, stockMax(ySill, up0 ? yEdge0 + 0.004 : ySill)));
    const yOpen1 = (stockMin(g.beltY - wallT - 0.004, stockMax(ySill, up1 ? yEdge1 + 0.004 : ySill)));
    const yA0 = underBed && pickupBed ? (stockMin(yOpen0, pickupBed.tubBottomYAt(p0.z)) - 0.004) : yOpen0;
    const yA1 = underBed && pickupBed ? (stockMin(yOpen1, pickupBed.tubBottomYAt(p1.z)) - 0.004) : yOpen1;
    // Rear liner starts outboard of the bed tub. Front liner owns the whole well.
    const xInner = underBed && pickupBed ? pickupBed.xLinerTuck : xWellIn;
    const rearArch = hull.arches.find((a) => a.cz < planes.zCabBack);
    const halfW = hull.spec.widthM * 0.5;
    const wxAbs = hull.spec.trackM === undefined ? stockMax(0.14, halfW - hull.frame.wheelWidth * 0.42) : hull.spec.trackM / 2;
    const tireIn = wxAbs - hull.frame.wheelWidth * 0.5;
    const tireOut = wxAbs + hull.frame.wheelWidth * 0.5;
    const segmentInTire = stockChoice(
      underBed &&
      rearArch != null &&
      xInner > tireIn - 0.002 &&
      xInner < tireOut + 0.002 &&
      stockMin(p0.z, p1.z) < rearArch.cz + rearArch.r &&
      stockMax(p0.z, p1.z) > rearArch.cz - rearArch.r);
    const yWallBot = segmentInTire ? stockMax(yA0, yA1) + 1 : (ySill - 0.002);
    const xSkin0 = (stockMax(xInner + 0.012, surface.wallXAt(p0.z, yOpen0) - wallT * 0.5));
    const xSkin1 = (stockMax(xInner + 0.012, surface.wallXAt(p1.z, yOpen1) - wallT * 0.5));
    if (underBed && pickupBed) {
      const xTub = pickupBed.xWallOuter + 0.002;
      const xJoin0 = (stockMin(xSkin0, xTub));
      const xJoin1 = (stockMin(xSkin1, xTub));
      pushWheelWell(archFacesL, p0.z, p1.z, yA0, yA1, xInner, xInner, xJoin0, xJoin1, yWallBot);
      if (stockChoice(xSkin0 > xJoin0 + 0.004 && xSkin1 > xJoin1 + 0.004)) {
        pushWheelWell(
          archFacesL, p0.z, p1.z, yOpen0, yOpen1,
          xJoin0, xJoin1, xSkin0, xSkin1,
          stockMax(yOpen0, yOpen1) + 1,
        );
      }
    } else {
      pushWheelWell(archFacesL, p0.z, p1.z, yA0, yA1, xInner, xInner, xSkin0, xSkin1, yWallBot);
    }
  }

  const panThickness = (stockMax(0.01, floorT - 0.002));
  ctx.solidMeshes.set('chassis_pan', true);
  const chassisPanMesh = quadShellPart(
    'chassis_pan',
    [...floorCenterFaces, ...floorSideFacesL, ...mirrorFacesX(floorSideFacesL)],
    panThickness,
    mat,
    'chassis',
    flatShading,
  );
  chassisPanMesh.userData.hullPanel = 'chassis_pan';
  const meshes: THREE.Mesh[] = [chassisPanMesh];
  if (archFacesL.length > 0) {
    const faces = [...archFacesL, ...mirrorFacesX(archFacesL)].filter(face => stockChoice(!!computeUnitFaceNormal(face)));
    const thickness = wallT * 0.75;
    ctx.solidMeshes.set('chassis_wheelhouses', true);
    meshes.push(
      quadShellPart(
        'chassis_wheelhouses',
        faces,
        thickness,
        mat,
        'chassis',
        flatShading,
      ),
    );
  }
  return meshes;
}

/** Builds underbody chassis + inset wheelhouse apron, front bumper, grille, headlights, hood, fenders, rockers, and optional flares. */
export function buildFrontClipAndChassis(ctx: VehicleBuildContext): void {
  const {
    spec, loadout, grid, hull, surface, mats, flatShading, chassisGroup,
    joints, wallT, floorT, bumperDepthM, flareExtraW, bumpWidthScale, bumpImpulseScale,
    fasciaDepth, grilleHalfW, isPickup, registerPart, buildHullPanelMesh, makeSocket,
  } = ctx;
  const { W, floorY, ySill, beltY, yNoseBelt, zFront, xOut, xSill, xSeamFront } = grid;
  const planes = hull.planes;

  // 1. Unified 6 cm Chassis floor pan + slim 15 mm front/quarter wheelhouse liners (no duplicate apron)
  const chassisMat = mats.panel('chassis');
  const underbody = new THREE.Group();
  underbody.name = 'chassis';
  const chassisMeshes = buildUnifiedChassisStructures(ctx, grid, hull, surface, isPickup, floorT, chassisMat, flatShading);
  for (const m of chassisMeshes) {
    m.userData.cadChassis = true;
    underbody.add(m);
  }
  chassisGroup.add(underbody);
  const chassisPan = chassisMeshes[0] ?? underbody;
  // Nominal chassis shell allocation; `buildProceduralVehicle` calibrates this bucket so
  // total vehicle mass (chassis + articulated body panels) matches `spec.baseMassKg`.
  registerPart('chassis', chassisPan, (spec.baseMassKg * 0.55), [0, floorY + floorT * 0.5, 0]);
  if (chassisMeshes[1]) {
    registerPart('chassis_wheelhouses', chassisMeshes[1], 8, [0, (floorY + ySill) * 0.5, 0]);
  }

  // 2. Chamfered Approach Front Bumper
  const yBumpTop = ySill;
  // Mounted one panel thickness above the floor line.
  const frontBumpPivot: Vec3 = [0, floorY + U, zFront];
  const bumperGroup = new THREE.Group();
  bumperGroup.name = 'bumper_front';
  bumperGroup.position.set(frontBumpPivot[0], frontBumpPivot[1], frontBumpPivot[2]);
  bumperGroup.add(buildHullPanelMesh('bumper_front_beam', 'bumper_front', mats.panel('bumper_front'), frontBumpPivot)!);
  for (const s of [-1, 1] as const) {
    const name = `bumper_duct_${s > 0 ? 'l' : 'r'}`;
    const size: THREE.Vector3Tuple = [0.22, stockMin(0.06, (yBumpTop - floorY) * 0.45), 0.02];
    const center: THREE.Vector3Tuple = [s * W * 0.25, 0, 0.105];
    bumperGroup.add(filletedPlate(name, size, center, mats.trim, 0.18, flatShading));
    ctx.solidMeshes.set(name, true);
  }
  const frontBumpMassKg = (18 * stockClamp(bumpWidthScale, 0.78, 1.35));
  const frontBumpBreakNs = Math.round(stockClamp(2100 * bumpImpulseScale, 1850, 2400));
  const frontBumpColSize: [number, number, number] = [
    (W + flareExtraW),
    (stockMax(0.12, yBumpTop - floorY)),
    (bumperDepthM),
  ];
  chassisGroup.add(bumperGroup);
  chassisGroup.add(makeSocket('Socket_Bumper_Front', frontBumpPivot));
  registerPart('bumper_front', bumperGroup, frontBumpMassKg, [0, frontBumpPivot[1], zFront + bumperDepthM * 0.5], true);
  joints.push({
    nodeName: 'bumper_front',
    connectedNodeName: 'Chassis',
    role: 'bumper',
    kind: 'fixed',
    axis: [0, 1, 0],
    limits: [0, 0],
    stiffness: 0,
    damping: 0,
    massKg: frontBumpMassKg,
    breakawayImpulseNs: frontBumpBreakNs,
    colliderSize: frontBumpColSize,
  });

  // 3. Slotted Grille Bezel + Headlights
  const fasciaTopY = yNoseBelt - wallT;
  const grilleBotY = yBumpTop;
  const grilleH = stockMax(0.08, fasciaTopY - grilleBotY);
  const grilleMidY = (grilleBotY + fasciaTopY) * 0.5;
  const fasciaHalfW = stockMax(0.24, stockMin(surface.xSeamAt(zFront), xSeamFront));
  const hlSpanW = fasciaHalfW - grilleHalfW;
  const hlCenterX = grilleHalfW + hlSpanW * 0.5;
  const lensT = U * 0.5;

  const gRim = stockMin(0.026, grilleH * 0.2);
  const slotHalfW = stockMax(0.06, grilleHalfW - gRim * 1.4);
  const slotGapY = stockMin(0.016, grilleH * 0.12);
  const slotH = stockMax(0.014, (grilleH - gRim * 2 - slotGapY) * 0.5);
  const grilleHoles: Vec2[][] =
    grilleH >= 0.11
      ? [
          [[-slotHalfW, grilleMidY + slotGapY * 0.5], [slotHalfW, grilleMidY + slotGapY * 0.5], [slotHalfW, grilleMidY + slotGapY * 0.5 + slotH], [-slotHalfW, grilleMidY + slotGapY * 0.5 + slotH]],
          [[-slotHalfW, grilleMidY - slotGapY * 0.5 - slotH], [slotHalfW, grilleMidY - slotGapY * 0.5 - slotH], [slotHalfW, grilleMidY - slotGapY * 0.5], [-slotHalfW, grilleMidY - slotGapY * 0.5]],
        ]
      : [];
  const grilleGroup = new THREE.Group();
  grilleGroup.name = 'grille';
  grilleGroup.add(
    extrudeProfile(
      'grille_bezel',
      [
        [-grilleHalfW, grilleBotY],
        [grilleHalfW, grilleBotY],
        [grilleHalfW, fasciaTopY],
        [-grilleHalfW, fasciaTopY],
      ],
      grilleHoles,
      makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]),
      fasciaDepth,
      mats.panel('grille'),
      { flatShading },
    ),
    filletedPlate(
      'grille_radiator_screen',
      [slotHalfW * 2.02, stockMax(0.04, grilleH - gRim * 1.6), lensT],
      [0, grilleMidY, zFront - fasciaDepth - lensT * 0.5 - 0.002],
      mats.trim,
      0.12,
      flatShading,
    ),
  );
  chassisGroup.add(grilleGroup);
  registerPart('grille', grilleGroup, 6, [0, grilleMidY, zFront]);

  for (const s of [-1, 1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const sideShort = s > 0 ? 'L' : 'R';
    const hx = s * hlCenterX;
    const hlHalfW = hlSpanW * 0.5;
    const rimW = stockMin(0.018, hlSpanW * 0.12);
    const rimH = stockMin(0.018, grilleH * 0.12);
    const cavityW = stockMax(0.04, hlSpanW - rimW * 2);
    const cavityH = stockMax(0.04, grilleH - rimH * 2);
    const cavityHalfW = cavityW * 0.5;
    const cavityHalfH = cavityH * 0.5;
    const cavityDepth = stockMax(0.03, fasciaDepth * 0.78);
    const beamY = grilleMidY + cavityH * 0.16;
    const signalY = grilleMidY - cavityH * 0.26;
    const beamH = stockMax(0.025, cavityH * 0.52);
    const signalH = stockMax(0.016, cavityH * 0.28);

    const pod = new THREE.Group();
    pod.name = `headlight_${side}`;

    // 1. Hollow recessed housing bezel frame + sealed rear bucket backplate
    const bezel = extrudeProfile(
      `hl_bezel_${side}`,
      [
        [hx - hlHalfW, grilleBotY],
        [hx + hlHalfW, grilleBotY],
        [hx + hlHalfW, fasciaTopY],
        [hx - hlHalfW, fasciaTopY],
      ],
      [
        [
          [hx - cavityHalfW, grilleMidY - cavityHalfH],
          [hx + cavityHalfW, grilleMidY - cavityHalfH],
          [hx + cavityHalfW, grilleMidY + cavityHalfH],
          [hx - cavityHalfW, grilleMidY + cavityHalfH],
        ],
      ],
      makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]),
      fasciaDepth,
      mats.trim,
      { flatShading },
    );
    const housingBack = filletedPlate(
      `hl_housing_back_${side}`,
      [hlSpanW * 0.96, grilleH * 0.96, lensT],
      [hx, grilleMidY, zFront - fasciaDepth - lensT * 0.5],
      mats.trim,
      0.12,
      flatShading,
    );

    // 2. Recessed chrome/mirror parabolic reflector bowl for main beam
    const reflector = loftSections(
      `hl_reflector_${side}`,
      {
        z: zFront - cavityDepth,
        yBot: beamY - beamH * 0.24,
        yTop: beamY + beamH * 0.24,
        halfWBot: cavityHalfW * 0.42,
        halfWTop: cavityHalfW * 0.42,
      },
      {
        z: zFront - lensT * 0.25,
        yBot: beamY - beamH * 0.48,
        yTop: beamY + beamH * 0.48,
        halfWBot: cavityHalfW * 0.94,
        halfWTop: cavityHalfW * 0.94,
      },
      mats.mirror,
      flatShading,
    );
    reflector.position.x = hx;

    // 3. Physical headlamp emitter / projector core inside the reflector bowl (KHR_materials_emissive_strength)
    const emitterW = stockMax(0.022, cavityW * 0.42);
    const emitterH = stockMax(0.018, beamH * 0.48);
    const emitterD = stockMax(0.014, cavityDepth * 0.42);
    const emitter = filletedPlate(
      `hl_emitter_${side}`,
      [emitterW, emitterH, emitterD],
      [hx, beamY, zFront - cavityDepth * 0.44],
      mats.headlight,
      0.42,
      flatShading,
    );
    emitter.userData.kolmoHeadlightLens = true;
    emitter.userData.kolmoHeadlightEmitter = true;

    // 4. Recessed amber turn-signal emitter in lower chamber
    const amberEmitter = filletedPlate(
      `hl_amber_${side}`,
      [cavityW * 0.86, signalH, stockMax(0.012, cavityDepth * 0.35)],
      [hx, signalY, zFront - cavityDepth * 0.38],
      mats.amber,
      0.28,
      flatShading,
    );

    // 5. Clear flush outer polycarbonate cover lens over the recessed cavity
    const coverLens = filletedPlate(
      `hl_lens_${side}`,
      [cavityW * 0.98, cavityH * 0.98, lensT * 0.7],
      [hx, grilleMidY, zFront + lensT * 0.25],
      mats.glass,
      0.18,
      flatShading,
    );

    // 6. KHR_lights_punctual spotlight emitter aligned with the physical projector

    pod.add(
      bezel,
      housingBack,
      reflector,
      emitter,
      amberEmitter,
      coverLens,
      makeSocket(`Socket_Headlight_${side.toUpperCase()}`, [hx, beamY, zFront + lensT]),
      makeSocket(`Socket_Headlight_${sideShort}`, [hx, beamY, zFront + lensT]),
    );
    chassisGroup.add(pod);
    registerPart(`headlight_${side}`, pod, 2.5, [hx, grilleMidY, zFront]);
  }

  // 4. Hood (hinged at cowl)
  {
    const hoodPivotPos: Vec3 = [0, beltY, planes.zCowl];
    const hoodPivot = new THREE.Group();
    hoodPivot.name = 'hood';
    hoodPivot.position.set(hoodPivotPos[0], hoodPivotPos[1], hoodPivotPos[2]);
    const hoodMesh = buildHullPanelMesh('hood_shell', 'hood', mats.panel('hood'), hoodPivotPos);
    if (hoodMesh) hoodPivot.add(hoodMesh);
    chassisGroup.add(hoodPivot);
    registerPart('hood', hoodPivot, 22, [0, (beltY + yNoseBelt) * 0.5, (planes.zCowl + planes.zFront) * 0.5], true);
    joints.push({
      nodeName: 'hood',
      connectedNodeName: 'Chassis',
      role: 'hood',
      kind: 'revolute',
      axis: [1, 0, 0],
      limits: [-1.05, 0],
      stiffness: 300,
      damping: 24,
      massKg: 22,
      breakawayImpulseNs: 2800,
    });
  }

  // 5. Front Fenders (breakaway fixed joints)
  const fenderMat = mats.panel('fender');
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const name = `fender_${side}` as const;
    // Bolted at the corner where fender, hood and door meet.
    const piv: Vec3 = [s * xOut, beltY, planes.zCowl];
    const fenderMassKg = (spec.baseMassKg * 0.045);
    chassisGroup.add(makeSocket(`Socket_Fender_${side.toUpperCase()}`, piv));
    const fenderGroup = new THREE.Group();
    fenderGroup.name = name;
    fenderGroup.position.set(piv[0], piv[1], piv[2]);
    const mesh = buildHullPanelMesh(`${name}_shell`, name, fenderMat, piv);
    if (mesh) fenderGroup.add(mesh);
    chassisGroup.add(fenderGroup);
    registerPart(name, fenderGroup, fenderMassKg, piv, true);
    joints.push({
      nodeName: name,
      connectedNodeName: 'Chassis',
      role: 'fender',
      kind: 'fixed',
      axis: [0, 1, 0],
      limits: [0, 0],
      stiffness: 0,
      damping: 0,
      massKg: fenderMassKg,
      breakawayImpulseNs: 1850,
    });
  }

  // 6. Rocker sills share the lower skin row, including the fender and bumper corners.
  const rockerMat = mats.panel('rocker');
  for (const side of ['l', 'r'] as const) {
    const name = `rocker_${side}` as const;
    const rocker = buildHullPanelMesh(name, name, rockerMat);
    if (!rocker) continue;
    // The chassis pan supplies the floor colliders. One convex hull here would span both wheel openings.
    ctx.solidMeshes.set(name, false);
    chassisGroup.add(rocker);
    registerPart(name, rocker, 10, [side === 'l' ? xSill : -xSill, (floorY + ySill) * 0.5, 0]);
  }

  // 7. Optional Wheel-Arch Fender Flares
  if (loadout.fenderFlares) {
    const flareMat = mats.panel('fender_flare');
    const flareOut = 0.055;
    const flareBand = 0.065;
    const segs = 6;
    for (let i = 0; i < hull.arches.length; i++) {
      const a = hull.arches[i]!;
      const ribbonL: ShellFace[] = [];
      const innerPts: [number, number][] = [];
      const outerPts: [number, number][] = [];
      for (let k = 0; k <= segs; k++) {
        const th = (Math.PI * k) / segs;
        const cz = a.cz + a.r * Math.cos(th);
        const cy = a.cy + a.r * Math.sin(th);
        if (cy < ySill - 0.01) continue;
        const clampedY = stockMin(beltY - U, stockMax(ySill, cy));
        const oz = a.cz + (a.r + flareBand) * Math.cos(th);
        const oy = stockMin(beltY - U * 0.5, stockMax(ySill, a.cy + (a.r + flareBand) * Math.sin(th)));
        innerPts.push([cz, clampedY]);
        outerPts.push([oz, oy]);
      }
      for (let k = 0; k + 1 < innerPts.length; k++) {
        const [zi0, yi0] = innerPts[k]!;
        const [zi1, yi1] = innerPts[k + 1]!;
        const [zo0, yo0] = outerPts[k]!;
        const [zo1, yo1] = outerPts[k + 1]!;
        ribbonL.push([
          [surface.wallXAt(zi0, yi0) + flareOut, yi0, zi0],
          [surface.wallXAt(zo0, yo0) + 0.006, yo0, zo0],
          [surface.wallXAt(zo1, yo1) + 0.006, yo1, zo1],
          [surface.wallXAt(zi1, yi1) + flareOut, yi1, zi1],
        ]);
      }
      if (ribbonL.length > 0) {
        for (const s of [1, -1] as const) {
          const fName = `fender_flare_${i}_${s > 0 ? 'l' : 'r'}`;
          const flare = quadShellPart(fName, s > 0 ? ribbonL : mirrorFacesX(ribbonL), wallT * 0.8, flareMat, 'static_part', flatShading);
          chassisGroup.add(flare);
          registerPart(fName, flare, 2.5, [s * (xOut + flareOut * 0.5), (ySill + a.cy + a.r) * 0.5, a.cz]);
        }
      }
    }
  }
}
