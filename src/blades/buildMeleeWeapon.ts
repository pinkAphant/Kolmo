import * as THREE from 'three';
import {
    extrudeProfileGeometry,
    finalizeGeometry,
    makeChamferBox,
    makeLathe,
    makeSocket,
    makeSweptTube,
    roundedRectProfile,
    type Vec3,
} from '@khr3/cad/mesh';
import { sampleChainPath } from './chainPath.ts';
import { exportMeleeKhrGlb } from './exporter.ts';
import {
  buildRingSweepGeometry,
  buildTriangularPyramidGeometry,
  countObjectTriangles,
  createAccentMaterial,
  createGripMaterial,
  createMetalMaterial,
  namedMesh,
} from './geometryUtils.ts';
import { buildBladeGeometry, buildSpearheadGeometry } from './kolmoMelee.ts';
import type { FingerPoints, HandGrip, KolmoParams, MeleeVec3 } from './types.ts';

export { countObjectTriangles } from './geometryUtils.ts';
export { exportMeleeKhrGlb };

export const MELEE_FINGER_SOCKET_NAMES = [
  'IK_Thumb_Primary',
  'IK_Index_Primary',
  'IK_Middle_Primary',
  'IK_Ring_Primary',
  'IK_Pinky_Primary',
  'IK_Thumb_Secondary',
  'IK_Index_Secondary',
  'IK_Middle_Secondary',
  'IK_Ring_Secondary',
  'IK_Pinky_Secondary',
] as const;

interface WeaponMaterials {
  steel: THREE.MeshPhysicalMaterial;
  darkSteel: THREE.MeshPhysicalMaterial;
  grip: THREE.MeshPhysicalMaterial;
  wrap: THREE.MeshPhysicalMaterial;
  accent: THREE.MeshPhysicalMaterial;
}

function createMaterials(p: KolmoParams): WeaponMaterials {
  let steel: THREE.MeshPhysicalMaterial | null = null;
  let darkSteel: THREE.MeshPhysicalMaterial | null = null;
  let grip: THREE.MeshPhysicalMaterial | null = null;
  let wrap: THREE.MeshPhysicalMaterial | null = null;
  let accent: THREE.MeshPhysicalMaterial | null = null;
  return {
    get steel() {
      return (steel ??= createMetalMaterial(p.kind === 'crowbar' ? '#a54f3f' : '#b8c2cc'));
    },
    get darkSteel() {
      return (darkSteel ??= createMetalMaterial('#3f4b59'));
    },
    get grip() {
      return (grip ??= createGripMaterial(p.kind === 'bright_saber' ? '#252c35' : '#503527'));
    },
    get wrap() {
      return (wrap ??= createGripMaterial(p.kind === 'bright_saber' ? '#111820' : '#2f2019'));
    },
    get accent() {
      return (accent ??= createAccentMaterial(p.kind === 'chainsaw' ? '#d59a27' : '#8291a2'));
    },
  };
}

function createSocketEmpty(name: string, y: number, socketId: string): THREE.Object3D {
  const socket = makeSocket(name, [0, y, 0]);
  socket.scale.set(1, 1, 1);
  socket.userData.socketId = socketId;
  return socket;
}

/** Chamfered cylinder lathe centered at Y=0 along ±Y with closed caps. */
function makeBeveledCollar(
  topR: number,
  botR: number,
  height: number,
  sides: number,
  chamferFrac = 0.18,
): THREE.BufferGeometry {
  const halfH = height * 0.5;
  const ch = Math.min(height * chamferFrac, Math.min(topR, botR) * 0.25, 0.004);
  const topIn = Math.max(0.002, topR - ch);
  const botIn = Math.max(0.002, botR - ch);
  return makeLathe(
    [
      [0, -halfH],
      [botIn, -halfH],
      [botR, -halfH + ch],
      [topR, halfH - ch],
      [topIn, halfH],
      [0, halfH],
    ],
    sides,
    { flatShading: true, uvTileM: 0.22, snapToLattice: false },
  );
}

function addGrip(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Grip';
  const sides = THREE.MathUtils.clamp(Math.round(p.gripSides), 5, 20);
  const halfL = p.gripLength * 0.5;
  const rTop = p.gripRadius;
  const rMid = p.gripRadius * 1.05;
  const rBot = p.gripRadius * 1.06;
  const ch = Math.min(0.004, p.gripLength * 0.06, p.gripRadius * 0.2);

  const core = namedMesh(
    'Grip_Core',
    makeLathe(
      [
        [0, -halfL],
        [rBot * 0.92, -halfL],
        [rBot, -halfL + ch],
        [rMid, 0],
        [rTop, halfL - ch],
        [rTop * 0.92, halfL],
        [0, halfL],
      ],
      sides,
      { flatShading: true, uvTileM: 0.22, snapToLattice: false },
    ),
    p.kind === 'bright_saber' ? materials.darkSteel : materials.grip,
  );
  group.add(core);

  const ribs = THREE.MathUtils.clamp(Math.round(p.gripRibs), 0, 14);
  if (ribs > 0) {
    const wrapR = p.gripRadius * 1.11;
    const ribTemplate = makeBeveledCollar(wrapR, wrapR, 0.009, sides, 0.22);
    for (let index = 0; index < ribs; index++) {
      const t = ribs === 1 ? 0.5 : index / (ribs - 1);
      const y = (t - 0.5) * p.gripLength * 0.82;
      const rib = namedMesh(`Grip_Wrap_${index}`, index === 0 ? ribTemplate : ribTemplate.clone(), materials.wrap);
      rib.position.y = y;
      group.add(rib);
    }
  }

  group.add(createSocketEmpty('Socket_Guard', p.gripLength * 0.5, 'Socket_Guard'));
  group.add(createSocketEmpty('Socket_Pommel', -p.gripLength * 0.5, 'Socket_Pommel'));
  root.add(group);
  return group;
}

function addGuard(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials): number {
  const top = p.gripLength * 0.5;
  const sides = THREE.MathUtils.clamp(Math.round(p.gripSides), 5, 20);
  if (p.guardStyle === 'none') {
    const collar = namedMesh(
      'Guard_Tang_Collar',
      makeBeveledCollar(p.gripRadius * 1.04, p.gripRadius * 1.12, 0.014, sides),
      materials.darkSteel,
    );
    collar.position.y = top + 0.003;
    root.add(collar);
    root.add(createSocketEmpty('Socket_Blade', top + 0.008, 'Socket_Blade'));
    return top + 0.008;
  }

  const group = new THREE.Group();
  group.name = 'Guard';
  group.position.y = top + p.guardHeight * 0.5;

  // Flush tang shoulder collar bridging Grip -> Guard with zero air-gap
  const shoulderCollar = namedMesh(
    'Guard_Tang_Collar',
    makeBeveledCollar(p.gripRadius * 1.1, p.gripRadius * 1.16, 0.008, sides),
    materials.darkSteel,
  );
  shoulderCollar.position.y = -p.guardHeight * 0.5 + 0.002;
  group.add(shoulderCollar);

  if (p.guardStyle === 'disk') {
    group.add(
      namedMesh(
        'Guard_Disk',
        makeBeveledCollar(p.guardWidth * 0.5, p.guardWidth * 0.45, p.guardHeight, 12, 0.2),
        materials.darkSteel,
      ),
    );
  } else {
    const guardBevel = Math.max(0.0025, Math.min(p.guardDepth, p.guardHeight) * 0.22);
    group.add(
      namedMesh(
        'Guard_Cross',
        makeChamferBox([p.guardDepth, p.guardHeight, p.guardWidth], guardBevel, {
          flatShading: true,
          uvTileM: 0.24,
          snapToLattice: false,
        }),
        materials.darkSteel,
      ),
    );
    if (p.guardStyle === 'cross') {
      const qx = p.guardDepth * 0.78;
      const qy = p.guardHeight * 0.8;
      const qz = p.guardWidth * 0.28;
      const qBevel = Math.max(0.0022, Math.min(qx, qy) * 0.24);
      const quillonGeo = makeChamferBox([qx, qy, qz], qBevel, { flatShading: true, uvTileM: 0.22, snapToLattice: false });
      for (const sign of [-1, 1] as const) {
        const quillon = namedMesh(
          `Guard_Quillon_${sign}`,
          sign === -1 ? quillonGeo : quillonGeo.clone(),
          materials.darkSteel,
        );
        quillon.position.set(0, p.guardHeight * 0.3, sign * p.guardWidth * 0.45);
        quillon.rotation.x = sign * 0.42;
        group.add(quillon);
      }
    }
  }
  root.add(group);
  const bladeBase = top + p.guardHeight;
  root.add(createSocketEmpty('Socket_Blade', bladeBase, 'Socket_Blade'));
  return bladeBase;
}

function addPommel(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials): void {
  const sides = THREE.MathUtils.clamp(Math.round(p.gripSides), 5, 20);
  const gripBottom = -p.gripLength * 0.5;
  if (p.pommelStyle === 'none') {
    const endCap = namedMesh(
      'Pommel_Butt_Cap',
      makeBeveledCollar(p.gripRadius * 1.07, p.gripRadius * 0.92, 0.008, sides),
      materials.darkSteel,
    );
    endCap.position.y = gripBottom - 0.003;
    root.add(endCap);
    return;
  }

  const group = new THREE.Group();
  group.name = 'Pommel';
  const collarH = Math.max(0.008, p.pommelSize * 0.28);
  const collarTopR = p.gripRadius * 1.09;
  const collarBotR = Math.max(p.gripRadius * 1.04, p.pommelSize * 0.52);

  // Continuous welded tang collar bridging Grip bottom -> Pommel body (zero air-gap)
  const collar = namedMesh(
    'Pommel_Tang_Collar',
    makeBeveledCollar(collarTopR, collarBotR, collarH, sides),
    materials.darkSteel,
  );
  collar.position.y = gripBottom - collarH * 0.5 + 0.002;
  group.add(collar);

  const collarBottom = gripBottom - collarH + 0.002;
  let geometry: THREE.BufferGeometry;
  let mainOffsetY = 0;

  if (p.pommelStyle === 'ring') {
    const majorR = p.pommelSize * 0.68;
    const tubeR = Math.max(0.004, p.pommelSize * 0.23);
    const loopPts: Vec3[] = Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      return [0, Math.sin(a) * majorR, Math.cos(a) * majorR] as Vec3;
    });
    geometry = makeSweptTube(loopPts, tubeR, {
      tubularSegments: 16,
      radialSegments: 6,
      closed: true,
      cad: { flatShading: true, uvTileM: 0.2, snapToLattice: false },
    });
    mainOffsetY = collarBottom - (majorR + tubeR) * 0.82;
  } else if (p.pommelStyle === 'ball') {
    const ballR = p.pommelSize * 0.8;
    geometry = finalizeGeometry(new THREE.IcosahedronGeometry(ballR, 0), {
      flatShading: true,
      forceBoxUVs: true,
      uvTileM: 0.2,
    });
    mainOffsetY = collarBottom - ballR * 0.72;
  } else if (p.pommelStyle === 'hook') {
    const hx = p.gripRadius * 1.45;
    const hy = p.pommelSize;
    const hz = p.pommelSize * 1.2;
    geometry = makeChamferBox([hx, hy, hz], Math.max(0.003, Math.min(hx, hy, hz) * 0.22), {
      flatShading: true,
      uvTileM: 0.2,
      snapToLattice: false,
    });
    mainOffsetY = collarBottom - p.pommelSize * 0.5 + 0.002;
  } else {
    const diskH = p.pommelSize * 0.6;
    geometry = makeBeveledCollar(p.pommelSize, p.pommelSize * 0.85, diskH, 10, 0.22);
    mainOffsetY = collarBottom - diskH * 0.5 + 0.002;
  }

  const pommelMain = namedMesh('Pommel_Main', geometry, materials.darkSteel);
  pommelMain.position.y = mainOffsetY;
  group.add(pommelMain);
  root.add(group);
}

function addShaft(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials, baseY: number): number {
  const sides = Math.max(6, Math.round(p.gripSides));
  const shaft = namedMesh(
    'Shaft_Main',
    makeBeveledCollar(p.gripRadius * 0.82, p.gripRadius * 0.9, p.shaftLength + 0.004, sides, 0.04),
    p.kind === 'cane' ? materials.grip : materials.darkSteel,
  );
  shaft.position.y = baseY + p.shaftLength * 0.5 - 0.002;
  root.add(shaft);
  return baseY + p.shaftLength;
}

function addBladeTangCollar(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials, baseY: number): void {
  const collarH = 0.016;
  const bx = Math.max(0.012, p.bladeThickness * 1.38);
  const bz = p.bladeWidth * 1.06;
  const bevel = Math.max(0.0025, Math.min(bx, collarH) * 0.22);
  const bolster = namedMesh(
    'Blade_Tang_Collar',
    makeChamferBox([bx, collarH, bz], bevel, { flatShading: true, uvTileM: 0.2, snapToLattice: false }),
    materials.darkSteel,
  );
  bolster.position.y = baseY + collarH * 0.5 - 0.002;
  root.add(bolster);
}

function addMace(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials, baseY: number): void {
  const center = new THREE.Vector3(0, baseY + p.maceRadius * 0.82, 0);
  const coreRaw = new THREE.IcosahedronGeometry(p.maceRadius, 0);
  const faceGeometry = coreRaw.index ? coreRaw.toNonIndexed() : coreRaw.clone();
  const coreGeometry = finalizeGeometry(coreRaw, {
    flatShading: true,
    forceBoxUVs: true,
    uvTileM: 0.25,
  });
  const core = namedMesh('Mace_Core_20Face', coreGeometry, materials.darkSteel);
  core.position.copy(center);
  root.add(core);

  const positions = faceGeometry.getAttribute('position');
  const spikes = new THREE.Group();
  spikes.name = 'Mace_Spikes';
  for (let face = 0; face < positions.count / 3; face++) {
    const a = new THREE.Vector3().fromBufferAttribute(positions, face * 3);
    const b = new THREE.Vector3().fromBufferAttribute(positions, face * 3 + 1);
    const c = new THREE.Vector3().fromBufferAttribute(positions, face * 3 + 2);
    const centroid = a.clone().add(b).add(c).divideScalar(3);
    const normal = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize();
    if (normal.dot(centroid) < 0) normal.negate();
    const apex = centroid.clone().addScaledVector(normal, p.spikeLength);
    const spike = namedMesh(
      `Mace_Spike_${String(face).padStart(2, '0')}`,
      buildTriangularPyramidGeometry(a, b, c, apex),
      materials.steel,
    );
    spike.position.copy(center);
    spikes.add(spike);
  }
  faceGeometry.dispose();
  root.add(spikes);
}

/** Pole-safe watertight capsule lathe along ±Y with zero degenerate pole triangles or zero normals. */
function makePoleSafeCapsule(
  radius: number,
  totalLength: number,
  sides = 12,
  capSegments = 3,
): THREE.BufferGeometry {
  const safeR = Math.max(0.002, radius);
  const cylLen = Math.max(0.01, totalLength - safeR * 2);
  const halfCyl = cylLen * 0.5;
  const profile: [number, number][] = [];
  for (let i = 0; i <= capSegments; i++) {
    const theta = -Math.PI * 0.5 + (i / capSegments) * (Math.PI * 0.5);
    const pr = i === 0 ? 0 : Math.cos(theta) * safeR;
    const py = -halfCyl + Math.sin(theta) * safeR;
    profile.push([pr, py]);
  }
  for (let i = 0; i <= capSegments; i++) {
    const theta = (i / capSegments) * (Math.PI * 0.5);
    const pr = i === capSegments ? 0 : Math.cos(theta) * safeR;
    const py = halfCyl + Math.sin(theta) * safeR;
    profile.push([pr, py]);
  }
  return makeLathe(profile, sides, { flatShading: true, uvTileM: 0.25, snapToLattice: false });
}

function addBrightSaber(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials, baseY: number): void {
  const r = p.gripRadius;
  const emitter = namedMesh(
    'Saber_Emitter',
    makeLathe(
      [
        [0, -0.0275],
        [r * 1.12, -0.0275],
        [r * 1.18, -0.015],
        [r * 1.02, 0.0],
        [r * 1.38, 0.014],
        [r * 1.35, 0.024],
        [r * 1.2, 0.0275],
        [0, 0.0275],
      ],
      12,
      { flatShading: true, uvTileM: 0.2, snapToLattice: false },
    ),
    materials.darkSteel,
  );
  emitter.position.y = baseY + 0.0275;
  root.add(emitter);

  const energy = new THREE.Group();
  energy.name = 'Energy_Blade';
  energy.visible = p.saberIgnited;
  const length = Math.max(0.2, p.bladeLength);
  const radius = Math.max(0.008, p.bladeWidth * 0.22);
  const color = new THREE.Color(p.saberColor);
  const coreMaterial = new THREE.MeshStandardMaterial({
    color: '#f4fbff',
    emissive: '#f4fbff',
    emissiveIntensity: 1.5,
    roughness: 0.2,
    metalness: 0.0,
    flatShading: true,
    toneMapped: false,
  });
  const core = namedMesh(
    'Saber_Core',
    makePoleSafeCapsule(radius * 0.55, length, 12, 3),
    coreMaterial,
  );
  core.position.y = baseY + 0.05 + length * 0.5;
  energy.add(core);

  const glowMaterial = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 1.2,
    roughness: 0.2,
    metalness: 0.0,
    flatShading: true,
    transparent: true,
    opacity: 0.32,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const glow = namedMesh(
    'Saber_Glow',
    makePoleSafeCapsule(radius, length, 12, 3),
    glowMaterial,
  );
  glow.position.copy(core.position);
  energy.add(glow);

  // Runtime emissive lighting stays outside the exported weapon hierarchy
  root.add(energy);
}

function addChainsaw(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials, baseY: number): void {
  const chassis = new THREE.Group();
  chassis.name = 'Chainsaw_Chassis';
  chassis.position.y = baseY + 0.075;

  const engine = namedMesh(
    'Chainsaw_Engine',
    makeChamferBox([0.13, 0.16, 0.19], 0.015, { flatShading: true, uvTileM: 0.25, snapToLattice: false }),
    materials.accent,
  );
  chassis.add(engine);

  const cover = namedMesh(
    'Chainsaw_Cover',
    makeBeveledCollar(0.073, 0.073, 0.018, 12, 0.2),
    materials.darkSteel,
  );
  cover.rotation.z = Math.PI / 2;
  cover.position.x = 0.074;
  chassis.add(cover);

  const pull = namedMesh(
    'Chainsaw_Recoil',
    makeChamferBox([0.04, 0.035, 0.075], 0.005, { flatShading: true, uvTileM: 0.2, snapToLattice: false }),
    materials.grip,
  );
  pull.position.set(0, 0.095, -0.03);
  chassis.add(pull);
  root.add(chassis);

  // Watertight capped tubular bail handle (replacing open partial-arc torus)
  const handlePts: Vec3[] = Array.from({ length: 10 }, (_, idx) => {
    const a = -Math.PI * 0.22 + (idx / 9) * Math.PI * 1.45;
    return [Math.cos(a) * 0.085, 0, Math.sin(a) * 0.085] as Vec3;
  });
  const loopHandle = namedMesh(
    'Chainsaw_Front_Handle',
    makeSweptTube(handlePts, 0.012, {
      tubularSegments: 18,
      radialSegments: 8,
      closed: false,
      cad: { flatShading: true, uvTileM: 0.2, snapToLattice: false },
    }),
    materials.grip,
  );
  loopHandle.position.set(0, baseY + 0.16, 0.06);
  root.add(loopHandle);

  const barLength = Math.max(0.3, p.bladeLength);
  const barBase = baseY + 0.12;
  const barProfile = roundedRectProfile(barLength, 0.068, 0.026, [0, 0], 3);
  const bar = namedMesh(
    'Chainsaw_Guide_Bar',
    extrudeProfileGeometry(barProfile, [], 0.026, 'YZ', 0, {
      bevelM: 0.004,
      flatShading: true,
      uvTileM: 0.25,
      snapToLattice: false,
    }),
    materials.darkSteel,
  );
  bar.position.y = barBase + barLength * 0.5;
  root.add(bar);

  const sprocketRadius = 0.047;
  const sprocketGeo = makeBeveledCollar(sprocketRadius, sprocketRadius, 0.038, 12, 0.14);
  for (const [label, y] of [
    ['Drive', barBase],
    ['Nose', barBase + barLength],
  ] as const) {
    const sprocket = namedMesh(
      `Chainsaw_${label}_Sprocket`,
      label === 'Drive' ? sprocketGeo : sprocketGeo.clone(),
      materials.steel,
    );
    sprocket.rotation.z = Math.PI / 2;
    sprocket.position.y = y;
    root.add(sprocket);
  }

  const chain = new THREE.Group();
  chain.name = 'Chain_Links';
  const count = THREE.MathUtils.clamp(Math.round(p.chainsawLinks), 16, 48);
  const centerY = barBase + barLength * 0.5;
  const samples = sampleChainPath(count, barLength, sprocketRadius);
  const plateTemplate = makeChamferBox([0.043, 0.028, 0.012], 0.0028, {
    flatShading: true,
    uvTileM: 0.18,
    snapToLattice: false,
  });
  const toothTemplate = makeLathe(
    [
      [0, -0.013],
      [0.012, -0.013],
      [0, 0.013],
    ],
    3,
    { flatShading: true, uvTileM: 0.15, snapToLattice: false },
  );

  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    const link = new THREE.Group();
    link.name = `Chain_Link_${String(index).padStart(2, '0')}`;
    link.position.set(sample.position[0], centerY + sample.position[1], sample.position[2]);
    link.rotation.x = sample.angleX;
    const plate = namedMesh(
      `Chain_Plate_${index}`,
      index === 0 ? plateTemplate : plateTemplate.clone(),
      materials.steel,
    );
    link.add(plate);
    if (index % 2 === 0) {
      const tooth = namedMesh(
        `Chain_Tooth_${index}`,
        index === 0 ? toothTemplate : toothTemplate.clone(),
        materials.darkSteel,
      );
      tooth.position.z = 0.016;
      tooth.rotation.x = Math.PI / 2;
      link.add(tooth);
    }
    chain.add(link);
  }
  root.add(chain);
}

function addToolBody(root: THREE.Group, p: KolmoParams, materials: WeaponMaterials, baseY: number): void {
  const points: MeleeVec3[] = [];
  if (p.kind === 'crowbar') {
    points.push([0, baseY - 0.04, -0.035], [0, baseY, 0]);
    for (let index = 1; index <= 6; index++) points.push([0, baseY + (p.bladeLength * index) / 6, 0]);
    points.push([0, baseY + p.bladeLength + 0.035, 0.025], [0, baseY + p.bladeLength + 0.055, 0.075]);
  } else if (p.kind === 'tire_iron') {
    points.push(
      [0, baseY, 0],
      [0, baseY + p.bladeLength * 0.72, 0],
      [0, baseY + p.bladeLength * 0.86, 0.035],
      [0, baseY + p.bladeLength, 0.085],
    );
  } else {
    points.push([0, baseY, 0], [0, baseY + p.bladeLength * 0.82, 0]);
    const hookRadius = Math.max(0.045, p.bladeCurve || 0.07);
    for (let index = 0; index <= 7; index++) {
      const angle = (index / 7) * Math.PI * 1.18;
      points.push([
        0,
        baseY + p.bladeLength * 0.82 + Math.sin(angle) * hookRadius + 0.02,
        hookRadius - Math.cos(angle) * hookRadius,
      ]);
    }
  }
  const body = namedMesh(
    p.kind === 'cane' ? 'Cane_Shaft_And_Hook' : `${p.kind === 'crowbar' ? 'Crowbar' : 'TireIron'}_Body`,
    buildRingSweepGeometry(
      points,
      p.kind === 'tire_iron' ? p.gripRadius * 0.72 : p.gripRadius * 0.8,
      Math.max(6, Math.round(p.gripSides)),
    ),
    p.kind === 'cane' ? materials.grip : materials.steel,
  );
  root.add(body);
  if (p.kind === 'tire_iron') {
    const socket = namedMesh(
      'TireIron_Lug_Socket',
      makeBeveledCollar(0.027, 0.027, 0.045, 6, 0.14),
      materials.darkSteel,
    );
    socket.position.set(0, baseY + p.bladeLength, 0.09);
    socket.rotation.x = Math.PI / 2;
    root.add(socket);
  }
}

function addHandSockets(root: THREE.Group, label: 'Primary' | 'Secondary', hand: HandGrip): void {
  const prefix = label === 'Primary' ? 'primary' : 'secondary';
  const palm = makeSocket(`IK_Palm_${label}`, hand.palm);
  palm.scale.set(1, 1, 1);
  palm.userData.socketId = label === 'Primary' ? 'grip_primary' : 'grip_secondary';
  root.add(palm);

  const gripSocketName = label === 'Primary' ? 'Socket_Grip_R' : 'Socket_Grip_Offhand_L';
  const gripSocket = makeSocket(gripSocketName, hand.palm);
  gripSocket.scale.set(1, 1, 1);
  gripSocket.userData.socketId = gripSocketName;
  root.add(gripSocket);

  for (const finger of Object.keys(hand.fingers) as (keyof FingerPoints)[]) {
    const fingerName = finger[0]!.toUpperCase() + finger.slice(1);
    const socket = makeSocket(`IK_${fingerName}_${label}`, hand.fingers[finger]);
    socket.scale.set(1, 1, 1);
    socket.userData.socketId = `finger_${finger}_${prefix}`;
    root.add(socket);
  }
}

/** Updates canonical palm & 10 `IK_*` finger socket positions on an existing built weapon in place. */
export function updateWeaponHandSockets(
  root: THREE.Object3D,
  primaryHand: HandGrip,
  offHand: HandGrip,
): void {
  root.getObjectByName('Socket_Grip_R')?.position.set(...primaryHand.palm);
  root.getObjectByName('Socket_Grip_Offhand_L')?.position.set(...offHand.palm);
  for (const [label, hand] of [
    ['Primary', primaryHand],
    ['Secondary', offHand],
  ] as const) {
    root.getObjectByName(`IK_Palm_${label}`)?.position.set(...hand.palm);
    for (const finger of Object.keys(hand.fingers) as (keyof FingerPoints)[]) {
      const name = finger[0]!.toUpperCase() + finger.slice(1);
      root.getObjectByName(`IK_${name}_${label}`)?.position.set(...hand.fingers[finger]);
    }
  }
}

export function buildReplacementGrip(p: KolmoParams, includeGuard = true): THREE.Group {
  const root = new THREE.Group();
  root.name = 'Replacement_Parametric_Grip';
  const materials = createMaterials(p);
  addGrip(root, p, materials);
  if (includeGuard) addGuard(root, p, materials);
  addPommel(root, p, materials);
  return root;
}

export function buildAttachmentSockets(primaryHand: HandGrip, offHand: HandGrip): THREE.Group {
  const root = new THREE.Group();
  root.name = 'KHR_Attachment_Sockets';
  addHandSockets(root, 'Primary', primaryHand);
  addHandSockets(root, 'Secondary', offHand);
  return root;
}

export function buildMeleeWeapon(p: KolmoParams, primaryHand: HandGrip, offHand: HandGrip): THREE.Group {
  const root = new THREE.Group();
  root.name = `KHR_Melee_${p.kind}`;
  root.userData.khrMelee = {
    convention: { origin: 'primary_palm', tip: '+Y', handle: '-Y', edge: '+Z', flats: '+-X' },
    triangles: 0,
  };
  const materials = createMaterials(p);
  addGrip(root, p, materials);
  const bladeBase = addGuard(root, p, materials);
  addPommel(root, p, materials);

  if (['short_sword', 'long_sword', 'heavy_sword', 'scimitar', 'dagger', 'hatchet'].includes(p.kind)) {
    const headBase = p.kind === 'hatchet' ? addShaft(root, p, materials, bladeBase) : bladeBase;
    if (p.kind === 'hatchet') {
      const collar = namedMesh(
        'Hatchet_Tang_Collar',
        makeBeveledCollar(p.gripRadius * 0.98, p.gripRadius * 0.92, 0.022, 8),
        materials.darkSteel,
      );
      collar.position.y = headBase - 0.008;
      root.add(collar);
    } else {
      addBladeTangCollar(root, p, materials, headBase);
    }
    const blade = namedMesh('Blade_Main', buildBladeGeometry(p), materials.steel);
    blade.position.y = p.kind === 'hatchet' ? headBase - 0.012 : headBase;
    root.add(blade);
  } else if (p.kind === 'spear') {
    const headBase = addShaft(root, p, materials, bladeBase);
    const spearCollar = namedMesh(
      'Spear_Tang_Collar',
      makeBeveledCollar(p.gripRadius * 0.96, p.gripRadius * 0.88, 0.024, 8),
      materials.darkSteel,
    );
    spearCollar.position.y = headBase - 0.004;
    root.add(spearCollar);
    const head = namedMesh('Spear_Head', buildSpearheadGeometry(p), materials.steel);
    head.position.y = headBase;
    root.add(head);
  } else if (p.kind === 'mace') {
    const headBase = addShaft(root, p, materials, bladeBase);
    const maceCollar = namedMesh(
      'Mace_Tang_Collar',
      makeBeveledCollar(p.gripRadius * 1.15, p.gripRadius * 0.92, 0.024, 8),
      materials.darkSteel,
    );
    maceCollar.position.y = headBase - 0.004;
    root.add(maceCollar);
    addMace(root, p, materials, headBase);
  } else if (p.kind === 'bright_saber') {
    addBrightSaber(root, p, materials, bladeBase);
  } else if (p.kind === 'chainsaw') {
    addChainsaw(root, p, materials, bladeBase);
  } else {
    addToolBody(root, p, materials, bladeBase);
  }

  addHandSockets(root, 'Primary', primaryHand);
  addHandSockets(root, 'Secondary', offHand);
  root.userData.khrMelee.triangles = countObjectTriangles(root);
  return root;
}
