import * as THREE from 'three';
import { qMm, type Vec3 } from '../cadLoft';
import type { CraftMaterialPalette } from './cadMaterials';
import { buildChamferBox, evaluateNaca4, loftClosedSectionRings, revolveProfile, sweepTube } from './cadOps';

export interface AirfoilStationSpec {
  /** Spanwise offset from wing root (`+X` port, `-X` starboard). */
  x: number;
  /** Dihedral vertical offset relative to root (`m`). */
  y: number;
  /** Leading-edge Z coordinate (`+Z` forward). */
  zLead: number;
  /** Trailing-edge Z coordinate (`-Z` aft, `zTrail < zLead`). */
  zTrail: number;
  /** Thickness-to-chord ratio (`0.08..0.16`). */
  thicknessRatio: number;
}

const WING_FULL_U = [0, 0.06, 0.16, 0.32, 0.52, 0.7, 0.86, 1.0] as const;
const WING_FORE_U = [0, 0.06, 0.16, 0.3, 0.46, 0.59, 0.692] as const;
const WING_AFT_U = [0.706, 0.8, 0.9, 1.0] as const;

function sampleAirfoilLoop(
  st: AirfoilStationSpec,
  camberM: number,
  camberP: number,
  uSamples: readonly number[],
  hasCoveStep = false
): Vec3[] {
  const chord = Math.max(0.06, st.zLead - st.zTrail);
  const upper: Vec3[] = [];
  const lower: Vec3[] = [];

  for (let i = 0; i < uSamples.length; i++) {
    const u = uSamples[i];
    const { yc, yt } = evaluateNaca4(camberM, camberP, st.thicknessRatio, u);
    const z = qMm(st.zLead - u * chord);
    const yC = st.y + yc * chord;
    const yT = yt * chord;
    if (i === 0 && u <= 1e-4) {
      upper.push([qMm(st.x), qMm(yC), z]);
    } else if (i === uSamples.length - 1 && u >= 0.999) {
      const teHalf = Math.max(0.002, chord * 0.004);
      upper.push([qMm(st.x), qMm(yC + teHalf), z]);
      lower.push([qMm(st.x), qMm(yC - teHalf), z]);
    } else {
      upper.push([qMm(st.x), qMm(yC + yT), z]);
      lower.push([qMm(st.x), qMm(yC - yT), z]);
    }
  }

  if (hasCoveStep) {
    // Recess a crisp 4 mm cove notch forward of the `0.70c` flap hinge line so the flap clicks flush without coplanar overlap
    const uCove = uSamples[uSamples.length - 1];
    const { yc } = evaluateNaca4(camberM, camberP, st.thicknessRatio, uCove);
    const zCove = qMm(st.zLead - (uCove - 0.015) * chord);
    const yMid = qMm(st.y + yc * chord);
    return [...upper, [qMm(st.x), yMid, zCove], ...lower.reverse()];
  }

  return [...upper, ...lower.reverse()];
}

export interface WingWithFlapResult {
  wingGroup: THREE.Group;
  flapGroup: THREE.Group;
  flapPivotWorld: [number, number, number];
  flapHingeAxis: [number, number, number];
  flapApproxSize: [number, number, number];
}

/**
 * Builds a 4-station NACA 4-digit cambered wing (`root -> flapInboard -> flapOutboard -> wingtip`)
 * with an integral trailing-edge flap cove (`0.70c..1.00c`) and a nested hinged flap solid
 * whose hinge axis aligns cleanly along the 3D swept `0.70c` spar line!
 */
export function buildNacaWingWithNestedFlap(opts: {
  wingName: string;
  flapName: string;
  side: 1 | -1;
  rootOriginWorld: Vec3;
  stationsLocal: readonly [AirfoilStationSpec, AirfoilStationSpec, AirfoilStationSpec, AirfoilStationSpec];
  camberM?: number;
  camberP?: number;
  mats: CraftMaterialPalette;
}): WingWithFlapResult {
  const { wingName, flapName, side, rootOriginWorld, stationsLocal, mats } = opts;
  const m = opts.camberM ?? 0.024;
  const p = opts.camberP ?? 0.4;

  const wingGroup = new THREE.Group();
  wingGroup.name = wingName;
  wingGroup.position.set(qMm(rootOriginWorld[0]), qMm(rootOriginWorld[1]), qMm(rootOriginWorld[2]));

  const r0Full = sampleAirfoilLoop(stationsLocal[0], m, p, WING_FULL_U);
  const r1Full = sampleAirfoilLoop(stationsLocal[1], m, p, WING_FULL_U);
  const r1Fore = sampleAirfoilLoop(stationsLocal[1], m, p, WING_FORE_U, true);
  const r2Fore = sampleAirfoilLoop(stationsLocal[2], m, p, WING_FORE_U, true);
  const r2Full = sampleAirfoilLoop(stationsLocal[2], m, p, WING_FULL_U);
  const r3Full = sampleAirfoilLoop(stationsLocal[3], m, p, WING_FULL_U);

  const tipCapStation: AirfoilStationSpec = {
    x: stationsLocal[3].x + side * 0.09,
    y: stationsLocal[3].y + 0.035,
    zLead: stationsLocal[3].zLead - 0.06,
    zTrail: stationsLocal[3].zTrail + 0.05,
    thicknessRatio: stationsLocal[3].thicknessRatio * 0.65,
  };
  const rTipCap = sampleAirfoilLoop(tipCapStation, m * 0.5, p, WING_FULL_U);

  // 1. Inboard full-chord wing root bay (`s0 -> s1`)
  const rootBayMesh = loftClosedSectionRings(`${wingName}_root`, [r0Full, r1Full], mats.wing);
  // 2. Mid-span forward spar box (`s1 -> s2`, `0..0.70c`) leaving exact trailing-edge cove for the flap
  const midSparMesh = loftClosedSectionRings(`${wingName}_spar`, [r1Fore, r2Fore], mats.wing, {
    capStart: false,
    capEnd: false,
  });
  // 3. Outboard full-chord panel (`s2 -> s3`, open outer end mated directly to wingtip fairing)
  const tipBayMesh = loftClosedSectionRings(`${wingName}_outboard`, [r2Full, r3Full], mats.wing, {
    capEnd: false,
  });
  // 4. Sculpted wingtip fairing (`s3 -> tipCap`) + proud navigation strobe lens
  const wingtipMesh = loftClosedSectionRings(`${wingName}_tip`, [r3Full, rTipCap], mats.wingTip, {
    capStart: false,
  });
  const navZ = qMm(tipCapStation.zLead - (tipCapStation.zLead - tipCapStation.zTrail) * 0.22);
  const navLens = buildChamferBox(
    `${wingName}_nav_light`,
    [0.036, 0.028, 0.09],
    0.008,
    side > 0 ? mats.navPort : mats.navStbd,
    { pos: [tipCapStation.x + side * 0.022, tipCapStation.y + 0.006, navZ] }
  );

  wingGroup.add(rootBayMesh, midSparMesh, tipBayMesh, wingtipMesh, navLens);

  // Compute exact 3D swept hinge pivot & unit hinge axis along the `0.70c` spar line from `s1` to `s2`
  const hingePointLocal = (st: AirfoilStationSpec): THREE.Vector3 => {
    const chord = st.zLead - st.zTrail;
    const { yc } = evaluateNaca4(m, p, st.thicknessRatio, 0.7);
    return new THREE.Vector3(st.x, st.y + yc * chord, st.zLead - 0.7 * chord);
  };
  const h1 = hingePointLocal(stationsLocal[1]);
  const h2 = hingePointLocal(stationsLocal[2]);
  const hMid = new THREE.Vector3().addVectors(h1, h2).multiplyScalar(0.5);

  const flapPivotWorld: [number, number, number] = [
    qMm(rootOriginWorld[0] + hMid.x),
    qMm(rootOriginWorld[1] + hMid.y),
    qMm(rootOriginWorld[2] + hMid.z),
  ];

  // Orient hinge axis toward `+X` (`port -> stbd` consistent sign so positive angle deflects trailing edge down)
  const axisVec = new THREE.Vector3().subVectors(h2, h1);
  if (axisVec.x < 0) axisVec.negate();
  axisVec.normalize();
  const flapHingeAxis: [number, number, number] = [
    Math.round(axisVec.x * 10000) / 10000,
    Math.round(axisVec.y * 10000) / 10000,
    Math.round(axisVec.z * 10000) / 10000,
  ];

  // Recess flap spanwise ends by 3 mm (`0.003 m`) inside the `[s1, s2]` cove bay so flap end-ribs never rub `r1Full`/`r2Full`
  const insetStation = (a: AirfoilStationSpec, b: AirfoilStationSpec, t: number): AirfoilStationSpec => ({
    x: THREE.MathUtils.lerp(a.x, b.x, t),
    y: THREE.MathUtils.lerp(a.y, b.y, t),
    zLead: THREE.MathUtils.lerp(a.zLead, b.zLead, t),
    zTrail: THREE.MathUtils.lerp(a.zTrail, b.zTrail, t),
    thicknessRatio: THREE.MathUtils.lerp(a.thicknessRatio, b.thicknessRatio, t),
  });
  const spanLen = Math.max(0.1, Math.abs(stationsLocal[2].x - stationsLocal[1].x));
  const epsT = Math.min(0.04, 0.004 / spanLen);
  const fSt1 = insetStation(stationsLocal[1], stationsLocal[2], epsT);
  const fSt2 = insetStation(stationsLocal[1], stationsLocal[2], 1 - epsT);

  const r1AftRoot = sampleAirfoilLoop(fSt1, m, p, WING_AFT_U);
  const r2AftRoot = sampleAirfoilLoop(fSt2, m, p, WING_AFT_U);
  const shiftToFlapLocal = (ring: readonly Vec3[]): Vec3[] =>
    ring.map((pt) => [
      qMm(rootOriginWorld[0] + pt[0] - flapPivotWorld[0]),
      qMm(rootOriginWorld[1] + pt[1] - flapPivotWorld[1]),
      qMm(rootOriginWorld[2] + pt[2] - flapPivotWorld[2]),
    ]);

  const flapGroup = new THREE.Group();
  flapGroup.name = flapName;
  flapGroup.position.set(...flapPivotWorld);
  const flapMesh = loftClosedSectionRings(
    `${flapName}_surface`,
    [shiftToFlapLocal(r1AftRoot), shiftToFlapLocal(r2AftRoot)],
    mats.flap
  );
  flapGroup.add(flapMesh);

  for (const frac of [0.26, 0.74]) {
    const fx = THREE.MathUtils.lerp(fSt1.x, fSt2.x, frac) + rootOriginWorld[0] - flapPivotWorld[0];
    const fairing = buildChamferBox(`${flapName}_hinge_${Math.round(frac * 100)}`, [0.028, 0.048, 0.14], 0.008, mats.strut, {
      pos: [fx, -0.028, -0.03],
    });
    flapGroup.add(fairing);
  }

  const spanW = Math.max(0.18, Math.abs(stationsLocal[2].x - stationsLocal[1].x));
  const avgChord =
    0.3 *
    0.5 *
    (stationsLocal[1].zLead - stationsLocal[1].zTrail + (stationsLocal[2].zLead - stationsLocal[2].zTrail));

  return {
    wingGroup,
    flapGroup,
    flapPivotWorld,
    flapHingeAxis,
    flapApproxSize: [qMm(spanW), 0.07, qMm(Math.max(0.16, avgChord))],
  };
}

/**
 * Builds a multi-rib swept symmetric NACA 0010 vertical stabilizer, canted tail, or horizontal stabilizer.
 */
export function buildAirfoilTailSurface(opts: {
  name: string;
  vertical: boolean;
  cantAngleRad?: number;
  span: number;
  rootChord: number;
  tipChord: number;
  sweepBack: number;
  thicknessRatio?: number;
  mat: THREE.Material;
  tipMat?: THREE.Material;
}): THREE.Group {
  const grp = new THREE.Group();
  grp.name = opts.name;
  const tRatio = opts.thicknessRatio ?? 0.11;
  const cant = opts.cantAngleRad ?? 0;

  const makeStationRing = (sFrac: number, chordScale = 1, tScale = 1): Vec3[] => {
    const sDist = opts.span * sFrac;
    const chord = THREE.MathUtils.lerp(opts.rootChord, opts.tipChord, Math.min(1, sFrac)) * chordScale;
    const zLead = opts.rootChord * 0.5 - opts.sweepBack * sFrac;
    const zTrail = zLead - chord;
    const baseRing = sampleAirfoilLoop(
      {
        x: sDist,
        y: 0,
        zLead,
        zTrail,
        thicknessRatio: tRatio * tScale,
      },
      0,
      0.3,
      WING_FULL_U
    );

    if (!opts.vertical) return baseRing;
    const sinC = Math.sin(cant);
    const cosC = Math.cos(cant);
    return baseRing.map(([sx, sy, sz]) => {
      const rx = -sy * cosC + sx * sinC;
      const ry = sx * cosC + sy * sinC;
      return [qMm(rx), qMm(ry), qMm(sz)] as Vec3;
    });
  };

  const r0 = makeStationRing(0);
  const r1 = makeStationRing(0.55);
  const r2 = makeStationRing(0.93);
  const r3 = makeStationRing(1.0, 0.72, 0.65);

  const mainMesh = loftClosedSectionRings(`${opts.name}_foil`, [r0, r1, r2], opts.mat, {
    capEnd: false,
  });
  const tipMesh = loftClosedSectionRings(`${opts.name}_tip`, [r2, r3], opts.tipMat ?? opts.mat, {
    capStart: false,
  });
  grp.add(mainMesh, tipMesh);
  return grp;
}

/**
 * Builds an articulated rotor / propeller assembly with revolved spinner cone, swashplate,
 * pitch-link rods, blade root cuffs, and NACA 0012 twisted airfoil blades with high-visibility tip caps.
 */
export function buildArticulatedRotorAssembly(opts: {
  name: string;
  bladeCount: number;
  radius: number;
  chord: number;
  mats: CraftMaterialPalette;
  hasSwashplate?: boolean;
  spinnerHeight?: number;
}): THREE.Group {
  const { name, radius, chord, mats } = opts;
  const blades = Math.max(2, Math.min(8, Math.round(opts.bladeCount)));
  const g = new THREE.Group();
  g.name = name;

  const hubR = Math.max(0.055, Math.min(0.19, radius * 0.085));
  const spinH = opts.spinnerHeight ?? hubR * 1.45;

  // 1. Aerodynamic revolved spinner dome + machined hub ring
  const spinnerProfile: [number, number][] = [
    [0, spinH],
    [hubR * 0.46, spinH * 0.76],
    [hubR * 0.82, spinH * 0.42],
    [hubR, spinH * 0.08],
    [hubR * 1.04, -hubR * 0.35],
    [hubR * 0.78, -hubR * 0.55],
    [0, -hubR * 0.55],
  ];
  g.add(revolveProfile(`${name}_spinner`, spinnerProfile, 12, mats.hub));

  // 2. Swashplate disc + collective collar + pitch-link rods
  if (opts.hasSwashplate) {
    const swashProfile: [number, number][] = [
      [hubR * 0.42, -hubR * 0.78],
      [hubR * 1.28, -hubR * 0.82],
      [hubR * 1.34, -hubR * 0.98],
      [hubR * 0.42, -hubR * 1.04],
    ];
    g.add(revolveProfile(`${name}_swashplate`, swashProfile, 12, mats.cuff));
  }

  // 3. Radial blade root cuffs + twisted NACA 0012 blades + high-visibility tip caps
  const bladeGroup = new THREE.Group();
  bladeGroup.name = `${name}_blades`;
  g.add(bladeGroup);

  const bladeU = [0, 0.12, 0.3, 0.56, 0.82, 1.0] as const;

  for (let i = 0; i < blades; i++) {
    const yaw = (i / blades) * Math.PI * 2;
    const arm = new THREE.Group();
    arm.name = `${name}_arm_${i}`;
    arm.rotation.y = yaw;

    const cuffStart = hubR * 0.88;
    const cuffEnd = Math.min(radius * 0.24, hubR + 0.24);
    const cuff = buildChamferBox(
      `${name}_cuff_${i}`,
      [chord * 0.58, Math.max(0.03, chord * 0.24), Math.max(0.06, cuffEnd - cuffStart)],
      0.008,
      mats.cuff,
      { pos: [0, 0, (cuffStart + cuffEnd) * 0.5] }
    );
    arm.add(cuff);

    if (opts.hasSwashplate) {
      const linkPts: Vec3[] = [
        [chord * 0.24, -hubR * 0.9, hubR * 1.12],
        [chord * 0.24, -0.005, cuffStart + 0.04],
      ];
      arm.add(sweepTube(`${name}_pitchlink_${i}`, linkPts, 0.009, 2, 6, mats.chrome));
    }

    const rootChord = chord * 1.06;
    const tipChord = chord * 0.76;
    const tipSplit = radius * 0.88;

    const makeBladeRing = (rSpan: number, chordVal: number, pitchRad: number): Vec3[] => {
      const cosP = Math.cos(pitchRad);
      const sinP = Math.sin(pitchRad);
      const upper: Vec3[] = [];
      const lower: Vec3[] = [];
      for (let k = 0; k < bladeU.length; k++) {
        const u = bladeU[k];
        const { yt } = evaluateNaca4(0, 0.3, 0.12, u);
        const cx = (0.32 - u) * chordVal;
        if (k === 0) {
          upper.push([qMm(cx * cosP), qMm(cx * sinP), qMm(rSpan)]);
        } else if (k === bladeU.length - 1) {
          upper.push([qMm(cx * cosP - 0.0015 * sinP), qMm(cx * sinP + 0.0015 * cosP), qMm(rSpan)]);
          lower.push([qMm(cx * cosP + 0.0015 * sinP), qMm(cx * sinP - 0.0015 * cosP), qMm(rSpan)]);
        } else {
          const yT = yt * chordVal;
          upper.push([qMm(cx * cosP - yT * sinP), qMm(cx * sinP + yT * cosP), qMm(rSpan)]);
          lower.push([qMm(cx * cosP + yT * sinP), qMm(cx * sinP - yT * cosP), qMm(rSpan)]);
        }
      }
      return [...upper, ...lower.reverse()];
    };

    const b0 = makeBladeRing(cuffEnd + 0.004, rootChord, 0.24);
    const b1 = makeBladeRing(radius * 0.54, THREE.MathUtils.lerp(rootChord, tipChord, 0.48), 0.15);
    const b2 = makeBladeRing(tipSplit, THREE.MathUtils.lerp(rootChord, tipChord, 0.88), 0.09);
    const b3 = makeBladeRing(radius, tipChord * 0.78, 0.06);

    arm.add(loftClosedSectionRings(`${name}_blade_main_${i}`, [b0, b1, b2], mats.blade, { capEnd: false }));
    arm.add(loftClosedSectionRings(`${name}_blade_tip_${i}`, [b2, b3], mats.wingTip, { capStart: false }));
    bladeGroup.add(arm);
  }

  return g;
}

/**
 * Builds a revolved de Laval convergent-divergent rocket / turbofan / RCS nozzle bell.
 * Local `+Y` is thrust direction; local `-Y` (`y = -qMm(length)`) is the exact open nozzle exit lip.
 */
export function buildDeLavalBellNozzle(opts: {
  name: string;
  exitRadius: number;
  length: number;
  mats: CraftMaterialPalette;
  isRcs?: boolean;
}): THREE.Group {
  const { name, exitRadius, length, mats, isRcs } = opts;
  const g = new THREE.Group();
  g.name = name;

  const segs = isRcs ? 8 : 16;
  const L = qMm(Math.max(0.08, length));
  const R = qMm(Math.max(0.03, exitRadius));
  const rThroat = R * 0.52;
  const wall = Math.max(0.006, R * 0.085);

  const collarProfile: [number, number][] = [
    [0, L * 0.16],
    [rThroat * 1.18, L * 0.16],
    [rThroat * 1.24, L * 0.02],
    [rThroat * 1.06, -L * 0.12],
    [rThroat * 1.14, -L * 0.2],
    [rThroat * 1.02, -L * 0.26],
    [rThroat * 0.82, -L * 0.26],
    [0, -L * 0.26],
  ];
  g.add(revolveProfile(`${name}_collar`, collarProfile, segs, mats.collar));

  const bellProfile: [number, number][] = [
    [0, -L * 0.265],
    [rThroat * 1.01, -L * 0.265],
    [R * 0.72, -L * 0.46],
    [R * 0.88, -L * 0.68],
    [R * 0.97, -L * 0.86],
    [R, -L],
    [Math.max(0.01, R - wall), -L],
    [Math.max(0.01, R * 0.84 - wall), -L * 0.68],
    [Math.max(0.01, rThroat * 0.88), -L * 0.32],
    [0, -L * 0.32],
  ];
  g.add(revolveProfile(`${name}_bell`, bellProfile, segs, isRcs ? mats.rcs : mats.bell));

  const coreProfile: [number, number][] = [
    [0, -L * 0.325],
    [Math.max(0.008, rThroat * 0.74), -L * 0.33],
    [Math.max(0.008, rThroat * 0.58), -L * 0.44],
    [0, -L * 0.46],
  ];
  g.add(revolveProfile(`${name}_core`, coreProfile, Math.max(8, segs - 4), mats.core));

  return g;
}

/**
 * Builds a sculpted tubular landing skid with curved forward bow, rear heel kick-up,
 * twin cross-tube struts, and anti-slip boarding step plates.
 */
export function buildTubularSkidGear(opts: {
  name: string;
  side: 1 | -1;
  length: number;
  tubeRadius?: number;
  strutHeight: number;
  inwardCant: number;
  mats: CraftMaterialPalette;
}): THREE.Group {
  const { name, side, length, strutHeight, inwardCant, mats } = opts;
  const r = opts.tubeRadius ?? 0.036;
  const halfL = length * 0.5;
  const grp = new THREE.Group();
  grp.name = name;

  const runnerPts: Vec3[] = [
    [0, r + 0.17, halfL],
    [0, r + 0.05, halfL * 0.82],
    [0, r, halfL * 0.58],
    [0, r, 0],
    [0, r, -halfL * 0.68],
    [0, r + 0.07, -halfL * 0.95],
  ];
  grp.add(sweepTube(`${name}_runner`, runnerPts, r, 14, 8, mats.strut));

  for (const zFrac of [0.38, -0.36]) {
    const zStrut = halfL * zFrac;
    const legPts: Vec3[] = [
      [0, r * 1.2, zStrut],
      [-side * inwardCant * 0.42, strutHeight * 0.55, zStrut],
      [-side * inwardCant, strutHeight, zStrut],
    ];
    grp.add(sweepTube(`${name}_leg_${zFrac > 0 ? 'f' : 'r'}`, legPts, r * 0.82, 6, 8, mats.strut));
    grp.add(
      buildChamferBox(`${name}_collar_${zFrac > 0 ? 'f' : 'r'}`, [r * 2.7, r * 2.2, r * 3.1], 0.008, mats.cuff, {
        pos: [0, r * 1.25, zStrut],
      })
    );
  }

  grp.add(
    buildChamferBox(`${name}_step`, [0.14, 0.022, 0.38], 0.005, mats.chassis, {
      pos: [side * 0.05, 0.05, halfL * 0.12],
    })
  );

  return grp;
}

/**
 * Builds a forged clamp bracket and chrome stub axle pin bridging a tubular landing skid runner
 * cleanly to an outboard ground-handling caster wheel hub.
 */
export function buildSkidCasterBracket(opts: {
  name: string;
  side: 1 | -1;
  runnerX: number;
  runnerY: number;
  runnerRadius: number;
  wheelX: number;
  wheelY: number;
  wheelZ: number;
  wheelWidth: number;
  mats: CraftMaterialPalette;
}): THREE.Group {
  const { name, side, runnerX, runnerY, runnerRadius, wheelX, wheelY, wheelZ, wheelWidth, mats } = opts;
  const grp = new THREE.Group();
  grp.name = name;

  const rX = qMm(side * Math.abs(runnerX));
  const wX = qMm(side * Math.abs(wheelX));
  const z = qMm(wheelZ);
  // Stop axle pin ~25% inside wheel hub width so it sits solidly inside the hub without coplanar cap overlap
  const axleTipX = qMm(wX - side * wheelWidth * 0.25);
  const wheelInnerX = Math.abs(wX) - wheelWidth * 0.5;
  const elbowAbsX = Math.min(wheelInnerX - 0.003, Math.abs(rX) + runnerRadius * 1.25 + 0.004);
  const elbowX = qMm(side * elbowAbsX);

  // Clamp cuff seated around the tubular skid runner (strictly narrower than elbowAbsX to prevent coplanar faces)
  grp.add(
    buildChamferBox(
      `${name}_cuff`,
      [runnerRadius * 2.24, runnerRadius * 2.24, runnerRadius * 2.5],
      0.005,
      mats.cuff,
      { pos: [rX, qMm(runnerY), z] }
    )
  );

  // Angled forged bracket arm from runner cuff up to the caster axle centerline
  grp.add(
    sweepTube(
      `${name}_arm`,
      [
        [rX, qMm(runnerY), z],
        [elbowX, qMm(wheelY), z],
      ],
      Math.max(0.011, runnerRadius * 0.42),
      3,
      6,
      mats.strut
    )
  );

  // Horizontal chrome stub axle bridging cleanly into the caster wheel hub
  grp.add(
    sweepTube(
      `${name}_axle`,
      [
        [qMm(elbowX - side * 0.004), qMm(wheelY), z],
        [axleTipX, qMm(wheelY), z],
      ],
      Math.max(0.009, runnerRadius * 0.34),
      2,
      6,
      mats.chrome
    )
  );

  return grp;
}

/**
 * Builds an oleo-pneumatic aircraft landing gear leg with upper trunnion, polished chrome shock piston,
 * and V-scissor torque links down to the wheel axle.
 */
export function buildOleoGearStrut(opts: {
  name: string;
  topWorld: Vec3;
  axleWorld: Vec3;
  mats: CraftMaterialPalette;
}): THREE.Group {
  const { name, topWorld, axleWorld, mats } = opts;
  const grp = new THREE.Group();
  grp.name = name;
  grp.position.set(qMm(topWorld[0]), qMm(topWorld[1]), qMm(topWorld[2]));

  const dx = axleWorld[0] - topWorld[0];
  const dy = axleWorld[1] - topWorld[1];
  const dz = axleWorld[2] - topWorld[2];
  const midPt: Vec3 = [dx * 0.58, dy * 0.58, dz * 0.58];
  const endPt: Vec3 = [dx, dy, dz];

  grp.add(sweepTube(`${name}_upper`, [[0, 0, 0], midPt], 0.044, 5, 8, mats.strut));
  grp.add(sweepTube(`${name}_piston`, [midPt, endPt], 0.028, 4, 8, mats.chrome));
  const kneePt: Vec3 = [dx * 0.78, dy * 0.78, dz * 0.78 - 0.11];
  grp.add(
    sweepTube(`${name}_scissor`, [midPt, kneePt, [dx * 0.95, dy * 0.95, dz * 0.95]], 0.015, 6, 6, mats.cuff)
  );

  return grp;
}

/**
 * Builds a multi-piece aircraft/spacecraft cockpit interior (floor tub, bolstered bucket or bench seats,
 * hooded instrument glareshield with dual MFD screens, rudder pedals, and sculpted cyclic/flight stick).
 */
export function buildDetailedCockpit(opts: {
  chassisGroup: THREE.Group;
  xSeat: number;
  ySeat: number;
  zSeat: number;
  dual: boolean;
  seatStyle: 'bucket' | 'bench';
  mats: CraftMaterialPalette;
  registerPart: (obj: THREE.Object3D, massKg: number, center: [number, number, number], articulated?: boolean) => void;
  addSocket: (name: string, pos: [number, number, number], color: number) => void;
  /** Optional height (m) of a steep stepped stair/ladder riser seated on a flat lower cabin floor pan beneath the seats. */
  seatRiserHeight?: number;
  /** Optional custom floor pan Z length (m) and Z center offset relative to zSeat. */
  floorLength?: number;
  floorZOffset?: number;
  /** Optional dashboard Y and Z offsets relative to default (ySeat + 0.34, zSeat + 0.58). */
  dashYOffset?: number;
  dashZOffset?: number;
  /** Omit the freestanding seat-back slab when the craft already provides a full-hull aft firewall bulkhead. */
  omitAftBulkhead?: boolean;
}): void {
  const {
    chassisGroup,
    xSeat,
    ySeat,
    zSeat,
    dual,
    seatStyle,
    mats,
    registerPart,
    addSocket,
    seatRiserHeight = 0,
    floorLength = 0.84,
    floorZOffset = 0.09,
    dashYOffset = 0,
    dashZOffset = 0,
    omitAftBulkhead = false,
  } = opts;
  const tubW = dual ? Math.abs(xSeat) * 2 + 0.34 : 0.5;
  const floorY = qMm(ySeat - seatRiserHeight - 0.025);
  const floorZ = qMm(zSeat + floorZOffset);

  const floorGrp = new THREE.Group();
  floorGrp.name = 'chassis_floorplate';
  floorGrp.position.set(0, floorY, floorZ);
  floorGrp.add(buildChamferBox('cockpit_floor_pan', [tubW, 0.036, floorLength], 0.008, mats.tub));

  // Optional steep stepped stair / ladder seat riser platform sitting squarely on the flat cabin floor deck
  if (seatRiserHeight >= 0.06) {
    const rH = qMm(seatRiserHeight);
    const localSeatZ = qMm(zSeat - floorZ);
    const riserW = qMm(tubW * 0.94);
    const step1H = qMm(rH * 0.5);
    const step2H = qMm(rH - step1H);

    // Lower wide step tread & structural base (sunk 4mm into floor pan to prevent coplanar faces)
    floorGrp.add(
      buildChamferBox('cockpit_riser_step_1', [riserW, qMm(step1H + 0.004), 0.56], 0.01, mats.chassis, {
        pos: [0, qMm(0.014 + (step1H + 0.004) * 0.5), qMm(localSeatZ + 0.05)],
      })
    );
    // Upper seat mounting platform resting atop step 1 (sunk 4mm into step 1)
    floorGrp.add(
      buildChamferBox('cockpit_riser_step_2', [riserW * 0.96, qMm(step2H + 0.004), 0.44], 0.01, mats.tub, {
        pos: [0, qMm(0.018 + step1H - 0.004 + (step2H + 0.004) * 0.5), qMm(localSeatZ - 0.01)],
      })
    );
    // Twin forward ladder/stair step rungs & side stringer rails for crisp industrial CAD readability
    for (const s of [1, -1] as const) {
      floorGrp.add(
        sweepTube(
          `cockpit_riser_rail_${s > 0 ? 'l' : 'r'}`,
          [
            [qMm(s * riserW * 0.42), 0.012, qMm(localSeatZ + 0.38)],
            [qMm(s * riserW * 0.42), qMm(0.018 + rH - 0.004), qMm(localSeatZ + 0.22)],
          ],
          0.014,
          3,
          6,
          mats.strut
        )
      );
    }
    floorGrp.add(
      buildChamferBox('cockpit_riser_tread_low', [riserW * 0.78, 0.022, 0.075], 0.004, mats.strut, {
        pos: [0, qMm(0.018 + rH * 0.32), qMm(localSeatZ + 0.34)],
      }),
      buildChamferBox('cockpit_riser_tread_mid', [riserW * 0.78, 0.022, 0.075], 0.004, mats.strut, {
        pos: [0, qMm(0.018 + rH * 0.68), qMm(localSeatZ + 0.28)],
      })
    );
  }

  if (!omitAftBulkhead) {
    floorGrp.add(
      buildChamferBox('cockpit_aft_bulkhead', [tubW * 0.94, 0.52, 0.045], 0.01, mats.tub, {
        pos: [0, qMm(seatRiserHeight + 0.27), qMm(zSeat - floorZ - 0.3)],
      })
    );
  }
  chassisGroup.add(floorGrp);
  registerPart(floorGrp, 22, [0, qMm(floorY + seatRiserHeight * 0.5), floorZ]);

  const dashY = qMm(ySeat + 0.34 + dashYOffset);
  const dashZ = qMm(zSeat + 0.58 + dashZOffset);
  const pedestalH = qMm(Math.max(0.24, dashY - 0.1 - (floorY + 0.012)));
  const dashGrp = new THREE.Group();
  dashGrp.name = 'dashboard';
  dashGrp.position.set(0, dashY, dashZ);
  dashGrp.add(buildChamferBox('dash_glareshield', [tubW * 0.88, 0.095, 0.24], 0.02, mats.dash, { pos: [0, 0.075, 0] }));
  dashGrp.add(
    buildChamferBox('dash_panel', [tubW * 0.84, 0.21, 0.14], 0.015, mats.dash, {
      pos: [0, -0.04, -0.02],
      rot: [-0.24, 0, 0],
    })
  );
  // Center avionics console pedestal grounding the dashboard cleanly into the flat cockpit floor pan
  dashGrp.add(
    buildChamferBox('dash_pedestal', [dual ? 0.18 : 0.22, pedestalH, 0.22], 0.014, mats.tub, {
      pos: [0, qMm(-0.1 - pedestalH * 0.5), -0.08],
    })
  );
  const mfdOffsets = dual ? [-0.2, 0.2] : [-0.1, 0.1];
  mfdOffsets.forEach((mx, idx) => {
    dashGrp.add(
      buildChamferBox(`dash_mfd_${idx}`, [0.15, 0.11, 0.02], 0.004, mats.mfd, {
        pos: [mx, -0.02, -0.095],
        rot: [-0.24, 0, 0],
      })
    );
  });
  chassisGroup.add(dashGrp);
  registerPart(dashGrp, 16, [0, dashY, dashZ]);

  const seatXs = dual && seatStyle !== 'bench' ? [xSeat, -xSeat] : [dual ? 0 : xSeat];
  const seatWidth = dual && seatStyle === 'bench' ? Math.abs(xSeat) * 2 + 0.42 : 0.44;
  seatXs.forEach((sx, idx) => {
    const sGrp = new THREE.Group();
    sGrp.name = idx === 0 ? 'seat_pilot' : 'seat_copilot';
    sGrp.position.set(qMm(sx), qMm(ySeat), qMm(zSeat));

    sGrp.add(buildChamferBox(`${sGrp.name}_pan`, [seatWidth, 0.08, 0.44], 0.018, mats.seat, { pos: [0, 0.05, 0.02] }));
    sGrp.add(
      buildChamferBox(`${sGrp.name}_back`, [seatWidth * 0.94, 0.54, 0.08], 0.018, mats.seat, {
        pos: [0, 0.33, -0.17],
        rot: [-0.15, 0, 0],
      })
    );
    sGrp.add(
      buildChamferBox(`${sGrp.name}_headrest`, [Math.min(0.24, seatWidth * 0.56), 0.18, 0.075], 0.02, mats.bolster, {
        pos: [0, 0.66, -0.23],
        rot: [-0.1, 0, 0],
      })
    );
    if (seatStyle === 'bucket') {
      for (const bs of [1, -1] as const) {
        sGrp.add(
          buildChamferBox(`${sGrp.name}_bolster_${bs > 0 ? 'l' : 'r'}`, [0.055, 0.12, 0.4], 0.014, mats.bolster, {
            pos: [bs * (seatWidth * 0.5 - 0.01), 0.1, 0.02],
          })
        );
      }
    }
    chassisGroup.add(sGrp);
    registerPart(sGrp, 18, [qMm(sx), qMm(ySeat + 0.22), qMm(zSeat)]);
  });

  const pilotX = dual ? Math.abs(xSeat) : xSeat;
  const stickBaseY = seatRiserHeight >= 0.06 ? qMm(floorY + 0.036) : qMm(ySeat + 0.04);
  const stickTopLocalY = qMm(ySeat + 0.35 - stickBaseY);
  const stickGrp = new THREE.Group();
  stickGrp.name = 'flight_stick';
  stickGrp.position.set(qMm(pilotX), stickBaseY, qMm(zSeat + 0.39));
  stickGrp.add(buildChamferBox('stick_boot', [0.1, 0.05, 0.1], 0.015, mats.dash));
  stickGrp.add(
    sweepTube(
      'stick_column',
      [
        [0, 0.02, 0],
        [0, qMm(stickTopLocalY * 0.56), -0.02],
        [0, stickTopLocalY, 0.015],
      ],
      0.018,
      6,
      7,
      mats.stick
    )
  );
  stickGrp.add(
    buildChamferBox('stick_grip_head', [0.055, 0.075, 0.065], 0.014, mats.bolster, {
      pos: [0, qMm(stickTopLocalY + 0.02), 0.02],
      rot: [0.18, 0, 0],
    })
  );
  chassisGroup.add(stickGrp);
  registerPart(stickGrp, 4, [qMm(pilotX), qMm(ySeat + 0.2), qMm(zSeat + 0.36)]);

  addSocket('Socket_Seat', [qMm(pilotX), qMm(ySeat + 0.12), qMm(zSeat)], 0xe879f9);
  addSocket('IK_Hips_Pilot', [qMm(pilotX), qMm(ySeat + 0.12), qMm(zSeat)], 0xe879f9);
  addSocket('IK_Hand_Yoke_R', [qMm(pilotX), qMm(ySeat + 0.36), qMm(zSeat + 0.38)], 0x38bdf8);
  addSocket('IK_Hand_Throttle_L', [qMm(pilotX + 0.24), qMm(ySeat + 0.24), qMm(zSeat + 0.22)], 0x38bdf8);
  addSocket('Socket_Exit', [qMm(pilotX + 1.35), qMm(Math.max(0.25, ySeat - 0.15)), qMm(zSeat)], 0x4ade80);
}

/**
 * Builds a modular external ordnance / auxiliary tank / sensor pod assembly with swept pylon strut
 * and separate non-overlapping forward radome cap.
 */
export function buildAeroPodAssembly(opts: {
  name: string;
  radius: number;
  length: number;
  strutHeight: number;
  mats: CraftMaterialPalette;
}): THREE.Group {
  const { name, radius, length, strutHeight, mats } = opts;
  const grp = new THREE.Group();
  grp.name = name;
  const halfL = length * 0.5;
  const splitY = halfL * 0.62;

  const body = revolveProfile(
    `${name}_body`,
    [
      [0, splitY],
      [radius * 0.85, splitY],
      [radius, halfL * 0.28],
      [radius, -halfL * 0.32],
      [radius * 0.76, -halfL * 0.72],
      [radius * 0.32, -halfL * 0.94],
      [0, -halfL],
    ],
    12,
    mats.pylon,
    { rotateX: Math.PI / 2 }
  );
  const noseCap = revolveProfile(
    `${name}_dome`,
    [
      [0, halfL * 1.02],
      [radius * 0.55, halfL * 0.88],
      [radius * 0.85, splitY + 0.003],
      [0, splitY + 0.003],
    ],
    12,
    mats.radomeTip,
    { rotateX: Math.PI / 2 }
  );
  grp.add(body, noseCap);

  if (strutHeight > 0.02) {
    grp.add(
      buildChamferBox(`${name}_pylon`, [Math.max(0.035, radius * 0.34), strutHeight, length * 0.36], 0.008, mats.strut, {
        pos: [0, radius * 0.85 + strutHeight * 0.48, 0],
      })
    );
  }
  return grp;
}
