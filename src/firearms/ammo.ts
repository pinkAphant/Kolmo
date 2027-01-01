/**
 * Cartridge and projectile meshes at three levels of detail. Ammunition is not a catalog asset, so
 * it stays a mesh drawing; weapons are khr3 CAD schemas (`weaponDocument.ts`).
 */
import * as THREE from "three";
import { exportKhrGlb, type KhrExportNodeSpec } from "@khr3/core";
import { validateGlbBinary } from "@khr3/core/glb";
import { ensureHeadlessFileReader } from "@khr3/core/headless";
import { buildSafeLathe } from "@khr3/cad/fabrication";
import { sanitizeGeometryForFlatGlbExport } from "@khr3/cad/finish";
import type { AmmoCrafterSpec, GlbValidationReport, WeaponArchetypeId } from "./physicsSchema.ts";
import { createAmmoBillboardResources, createArmoryMaterials, enforceFlatShadingOnOpaqueMaterials } from "./materials.ts";
import { DEFAULT_AMMO_CRAFTER } from "./weaponSpecs.ts";

export interface AmmoLodGeometrySet {
  projectileLod0: THREE.BufferGeometry;
  projectileLod1: THREE.BufferGeometry;
  projectileLod2: THREE.BufferGeometry;
  casingLod0: THREE.BufferGeometry;
  casingLod1: THREE.BufferGeometry;
  casingLod2: THREE.BufferGeometry;
  /** Exact casing base-to-mouth height in SI meters so upright cartridges stand flush on Y=0 */
  caseLengthM: number;
  /** Local Z offset for upright casing center above pedestal (`caseLengthM * 0.5`) */
  uprightCaseZ: number;
  /** Local Z offset for upright projectile seated cleanly into the casing mouth */
  uprightProjZ: number;
  /** Total assembled cartridge height in SI meters */
  totalHeightM: number;
  triCounts: { lod0: number; lod1: number; lod2: number };
  dispose: () => void;
}

function countGeoTris(g: THREE.BufferGeometry): number {
  if (g.index) return Math.round(g.index.count / 3);
  return Math.round((g.attributes.position?.count ?? 0) / 3);
}

function computeAmmoDimensionsAndBuilders(
  archetypeId: WeaponArchetypeId,
  crafterSpec: AmmoCrafterSpec,
) {
  const rScale = Math.max(0.65, Math.min(1.75, crafterSpec.caliberScale));
  const lScale = Math.max(0.7, Math.min(1.65, crafterSpec.lengthScale));
  const payload = crafterSpec.payload;

  let baseR = 0.0046;
  let projL = 0.015;
  let caseL = 0.019;

  if (payload === "warhead-85mm") {
    baseR = 0.024;
    projL = 0.096;
    caseL = 0.072;
  } else if (payload === "grenade-40mm") {
    baseR = 0.0195;
    projL = 0.052;
    caseL = 0.046;
  } else if (payload === "hull-12ga") {
    baseR = 0.0094;
    projL = 0.02;
    caseL = 0.056;
  } else if (payload === "rifle-762") {
    baseR = 0.006;
    projL = 0.026;
    caseL = 0.051;
  } else if (payload === "spire-556") {
    baseR = 0.0048;
    projL = 0.019;
    caseL = 0.042;
  } else if (payload === "magnum-44") {
    baseR = 0.0056;
    projL = 0.018;
    caseL = 0.0326;
  } else if (payload === "heavy-45") {
    baseR = 0.0058;
    projL = 0.0165;
    caseL = 0.0228;
  } else if (archetypeId === "rpg" && payload === "service-9mm") {
    baseR = 0.0046;
    projL = 0.015;
    caseL = 0.019;
  }

  const R = baseR * rScale;
  const L = projL * lScale;
  const cL = caseL * lScale;
  const maxRadiusM = payload === "warhead-85mm" ? R * 1.25 : R * 1.22;

  const makeProjectile = (sides: number): THREE.BufferGeometry => {
    let pts: [number, number][];
    if (payload === "warhead-85mm") {
      pts = [
        [0.0001, -L * 0.5],
        [R * 0.46, -L * 0.5],
        [R * 0.52, -L * 0.22],
        [R * 1.25, L * 0.08],
        [R * 1.18, L * 0.28],
        [R * 0.36, L * 0.62],
        [R * 0.14, L * 0.72],
        [0.0001, L * 0.75],
      ];
    } else if (payload === "grenade-40mm") {
      pts = [
        [0.0001, -L * 0.48],
        [R * 0.96, -L * 0.48],
        [R * 0.98, L * 0.08],
        [R * 0.84, L * 0.36],
        [R * 0.48, L * 0.54],
        [0.0001, L * 0.6],
      ];
    } else if (payload === "spire-556" || payload === "rifle-762") {
      const neckR = R * 0.64;
      pts = [
        [0.0001, -L * 0.5],
        [neckR * 0.84, -L * 0.5],
        [neckR, -L * 0.34],
        [neckR, L * 0.02],
        [neckR * 0.68, L * 0.36],
        [0.0001, L * 0.66],
      ];
    } else if (payload === "hull-12ga") {
      pts = [
        [0.0001, -L * 0.45],
        [R * 0.92, -L * 0.45],
        [R * 0.92, L * 0.18],
        [R * 0.72, L * 0.42],
        [0.0001, L * 0.5],
      ];
    } else if (payload === "heavy-45" || payload === "magnum-44") {
      pts = [
        [0.0001, -L * 0.46],
        [R, -L * 0.46],
        [R, L * 0.08],
        [R * 0.78, L * 0.38],
        [R * 0.42, L * 0.46],
        [R * 0.26, L * 0.34],
        [0.0001, L * 0.34],
      ];
    } else {
      pts = [
        [0.0001, -L * 0.46],
        [R, -L * 0.46],
        [R, L * 0.06],
        [R * 0.78, L * 0.38],
        [0.0001, L * 0.56],
      ];
    }
    return buildSafeLathe(pts, sides, true, 3);
  };

  const makeCasing = (sides: number): THREE.BufferGeometry => {
    const cR = R * 1.06;
    if (payload === "spire-556" || payload === "rifle-762") {
      const neckR = R * 0.7;
      const pts: [number, number][] = [
        [0.0001, -cL * 0.5],
        [cR * 1.04, -cL * 0.5],
        [cR * 1.04, -cL * 0.44],
        [cR * 0.88, -cL * 0.4],
        [cR, -cL * 0.34],
        [cR * 0.96, cL * 0.18],
        [neckR, cL * 0.32],
        [neckR, cL * 0.5],
        [neckR * 0.84, cL * 0.5],
        [neckR * 0.84, cL * 0.24],
        [0.0001, cL * 0.24],
      ];
      return buildSafeLathe(pts, sides, true, 3);
    }
    if (payload === "hull-12ga" || payload === "grenade-40mm") {
      const pts: [number, number][] = [
        [0.0001, -cL * 0.5],
        [cR * 1.12, -cL * 0.5],
        [cR * 1.12, -cL * 0.45],
        [cR * 1.02, -cL * 0.44],
        [cR, cL * 0.5],
        [cR * 0.88, cL * 0.5],
        [cR * 0.88, cL * 0.28],
        [0.0001, cL * 0.28],
      ];
      return buildSafeLathe(pts, sides, true, 3);
    }
    if (payload === "warhead-85mm") {
      const stemR = R * 0.48;
      const pts: [number, number][] = [
        [0.0001, -cL * 0.5],
        [stemR * 1.18, -cL * 0.5],
        [stemR * 0.94, -cL * 0.32],
        [stemR, cL * 0.5],
        [stemR * 0.82, cL * 0.5],
        [0.0001, cL * 0.25],
      ];
      return buildSafeLathe(pts, sides, true, 3);
    }
    const rimMul = payload === "magnum-44" ? 1.16 : 1.06;
    const pts: [number, number][] = [
      [0.0001, -cL * 0.5],
      [cR * rimMul, -cL * 0.5],
      [cR * rimMul, -cL * 0.42],
      [cR * 0.9, -cL * 0.36],
      [cR, -cL * 0.28],
      [cR * 0.98, cL * 0.5],
      [cR * 0.84, cL * 0.5],
      [cR * 0.84, cL * 0.2],
      [0.0001, cL * 0.2],
    ];
    return buildSafeLathe(pts, sides, true, 3);
  };

  const uprightCaseZ = cL * 0.5;
  const uprightProjZ = cL + L * 0.24;
  const totalHeightM =
    cL + L * (payload === "warhead-85mm" ? 0.99 : payload === "spire-556" ? 0.9 : 0.78);

  return {
    cL,
    uprightCaseZ,
    uprightProjZ,
    totalHeightM,
    maxRadiusM,
    makeProjectile,
    makeCasing,
  };
}

/**
 * Parametric cartridge generator (`LOD0` N-gon up to 20-gon, `LOD1` 6-gon, `LOD2` 3-gon).
 */
export function buildAmmoLodSet(
  archetypeId: WeaponArchetypeId,
  radialSides: number,
  crafterSpec: AmmoCrafterSpec = DEFAULT_AMMO_CRAFTER,
): AmmoLodGeometrySet {
  const n0 = Math.max(3, Math.min(20, Math.round(radialSides)));
  const { cL, uprightCaseZ, uprightProjZ, totalHeightM, makeProjectile, makeCasing } =
    computeAmmoDimensionsAndBuilders(archetypeId, crafterSpec);

  const projectileLod0 = makeProjectile(n0);
  const projectileLod1 = makeProjectile(6);
  const projectileLod2 = makeProjectile(3);

  const casingLod0 = makeCasing(n0);
  const casingLod1 = makeCasing(6);
  const casingLod2 = makeCasing(3);

  return {
    projectileLod0,
    projectileLod1,
    projectileLod2,
    casingLod0,
    casingLod1,
    casingLod2,
    caseLengthM: cL,
    uprightCaseZ,
    uprightProjZ,
    totalHeightM,
    triCounts: {
      lod0: countGeoTris(projectileLod0) + countGeoTris(casingLod0),
      lod1: countGeoTris(projectileLod1) + countGeoTris(casingLod1),
      lod2: countGeoTris(projectileLod2) + countGeoTris(casingLod2),
    },
    dispose: () => {
      projectileLod0.dispose();
      projectileLod1.dispose();
      projectileLod2.dispose();
      casingLod0.dispose();
      casingLod1.dispose();
      casingLod2.dispose();
    },
  };
}

export interface AmmoLodChainStep {
  lodIndex: number;
  sides: number;
  isBillboard: boolean;
  label: string;
  projectileGeo: THREE.BufferGeometry | null;
  casingGeo: THREE.BufferGeometry | null;
  billboardGeo: THREE.BufferGeometry | null;
  triCount: number;
  lodSwitchDistanceM: number;
}

export interface AmmoLodChainSet {
  steps: AmmoLodChainStep[];
  caseLengthM: number;
  uprightCaseZ: number;
  uprightProjZ: number;
  totalHeightM: number;
  maxRadiusM: number;
  dispose: () => void;
}

/**
 * Generates the descending cartridge LOD chain from `maxSides` (`20`-gon max)
 * through intermediate N-gons (`20, 16, 12, 8, 6, 4, 3`) down to a `2`-gon (`2`-triangle)
 * alpha-cutout silhouette billboard.
 */
export function buildAmmoLodChain(
  archetypeId: WeaponArchetypeId,
  maxSides: number,
  crafterSpec: AmmoCrafterSpec = DEFAULT_AMMO_CRAFTER,
): AmmoLodChainSet {
  const heroSides = Math.max(4, Math.min(20, Math.round(maxSides)));
  const { cL, uprightCaseZ, uprightProjZ, totalHeightM, maxRadiusM, makeProjectile, makeCasing } =
    computeAmmoDimensionsAndBuilders(archetypeId, crafterSpec);

  const canonicalSteps = [20, 16, 12, 8, 6, 4, 3, 2];
  const sideTargets: number[] = [heroSides];
  for (let i = 0; i < canonicalSteps.length; i++) {
    const cand = canonicalSteps[i]!;
    if (cand < heroSides) {
      sideTargets.push(cand);
    }
  }

  const steps: AmmoLodChainStep[] = [];
  const baseSwitchDist = Math.max(0.22, totalHeightM * 4.5);

  for (let i = 0; i < sideTargets.length; i++) {
    const sides = sideTargets[i]!;
    const lodSwitchDistanceM = i === 0 ? 0 : Number((baseSwitchDist * i * 0.72).toFixed(3));
    if (sides === 2) {
      const billboardGeo = new THREE.PlaneGeometry(maxRadiusM * 2.24, totalHeightM).translate(
        0,
        totalHeightM * 0.5,
        0,
      );
      steps.push({
        lodIndex: i,
        sides: 2,
        isBillboard: true,
        label: "2-gon Alpha Billboard",
        projectileGeo: null,
        casingGeo: null,
        billboardGeo,
        triCount: countGeoTris(billboardGeo),
        lodSwitchDistanceM,
      });
    } else {
      const projectileGeo = makeProjectile(sides);
      const casingGeo = makeCasing(sides);
      steps.push({
        lodIndex: i,
        sides,
        isBillboard: false,
        label: i === 0 ? `${sides}-gon Hero` : `${sides}-gon LOD${i}`,
        projectileGeo,
        casingGeo,
        billboardGeo: null,
        triCount: countGeoTris(projectileGeo) + countGeoTris(casingGeo),
        lodSwitchDistanceM,
      });
    }
  }

  return {
    steps,
    caseLengthM: cL,
    uprightCaseZ,
    uprightProjZ,
    totalHeightM,
    maxRadiusM,
    dispose: () => {
      for (let i = 0; i < steps.length; i++) {
        steps[i]!.projectileGeo?.dispose();
        steps[i]!.casingGeo?.dispose();
        steps[i]!.billboardGeo?.dispose();
      }
    },
  };
}

function sanitizeExportSceneGeometries(root: THREE.Object3D): THREE.BufferGeometry[] {
  const tempGeos: THREE.BufferGeometry[] = [];
  const cache = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    let clean = cache.get(obj.geometry);
    if (!clean) {
      clean = sanitizeGeometryForFlatGlbExport(obj.geometry);
      cache.set(obj.geometry, clean);
      tempGeos.push(clean);
    }
    obj.geometry = clean;
  });
  return tempGeos;
}

export async function buildAmmoLodsGlbBuffer(
  archetypeId: WeaponArchetypeId,
  radialSides: number,
  ammoSpec?: AmmoCrafterSpec,
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport }> {
  ensureHeadlessFileReader();
  const mats = createArmoryMaterials("parkerized", { useTrimTextures: false });
  const sides = ammoSpec?.radialSides ?? radialSides;
  const payload = ammoSpec?.payload ?? "service-9mm";
  const calScale = ammoSpec?.caliberScale ?? 1.0;
  const lenScale = ammoSpec?.lengthScale ?? 1.0;
  const chain = buildAmmoLodChain(archetypeId, sides, ammoSpec);
  const billboardRes = createAmmoBillboardResources(payload, { attachMap: false });

  const root = new THREE.Group();
  root.name = `AmmoPack_${payload}_${sides}gon`;

  const projMat =
    payload === "warhead-85mm"
      ? mats.warheadOlive
      : payload === "grenade-40mm"
        ? mats.smokeCanisterAmber
        : payload === "hull-12ga"
          ? mats.darkGunmetal
          : mats.copperTip;
  const caseMat =
    payload === "hull-12ga"
      ? mats.shotgunHullRed
      : payload === "warhead-85mm" || payload === "grenade-40mm"
        ? mats.darkGunmetal
        : mats.brass;

  const spacingX = Math.max(0.055, chain.maxRadiusM * 4.2);
  const halfSpan = (chain.steps.length - 1) * 0.5;
  const baseMass =
    payload === "warhead-85mm"
      ? 1.45
      : payload === "grenade-40mm"
        ? 0.23
        : payload === "hull-12ga"
          ? 0.036
          : payload === "spire-556"
            ? 0.012
            : payload === "heavy-45"
              ? 0.021
              : 0.012;
  const massKg = Number((baseMass * calScale * calScale * lenScale).toFixed(4));
  const capRadius = Number(
    (
      (payload === "warhead-85mm"
        ? 0.032
        : payload === "grenade-40mm"
          ? 0.02
          : payload === "hull-12ga"
            ? 0.01
            : payload === "heavy-45"
              ? 0.0062
              : 0.005) * calScale
    ).toFixed(4),
  );
  const capHeight = Number(Math.max(0.012, chain.totalHeightM).toFixed(4));

  const specs: KhrExportNodeSpec[] = [];

  for (let i = 0; i < chain.steps.length; i++) {
    const step = chain.steps[i]!;
    const xPos = Number(((i - halfSpan) * spacingX).toFixed(4));
    const cart = new THREE.Group();
    cart.name = `Cartridge_LOD${i}_${step.sides}gon`;
    cart.position.set(xPos, 0, 0);

    if (step.isBillboard && step.billboardGeo) {
      const bMesh = new THREE.Mesh(step.billboardGeo, billboardRes.material);
      bMesh.name = `Billboard_LOD${i}_2gon`;
      cart.add(bMesh);
    } else if (step.casingGeo && step.projectileGeo) {
      const upright = new THREE.Group();
      upright.name = `UprightAssembly_LOD${i}`;
      upright.rotation.x = -Math.PI / 2;

      const cMesh = new THREE.Mesh(step.casingGeo, caseMat);
      cMesh.name = `Case_LOD${i}`;
      cMesh.position.set(0, 0, chain.uprightCaseZ);

      const pMesh = new THREE.Mesh(step.projectileGeo, projMat);
      pMesh.name = `Projectile_LOD${i}`;
      pMesh.position.set(0, 0, chain.uprightProjZ);

      upright.add(cMesh, pMesh);
      cart.add(upright);
    }

    // Center upright +Y capsule collider at half cartridge height so Rapier computes exact CoM & inertia natively
    const colNode = new THREE.Object3D();
    colNode.name = `${cart.name}_Collider`;
    colNode.position.set(0, Number((capHeight * 0.5).toFixed(4)), 0);
    cart.add(colNode);

    specs.push(
      {
        nodeName: cart.name,
        motion: {
          isKinematic: false,
          mass: massKg,
        },
        extras: {
          weaponRole: "assembled_cartridge",
          payload,
          lodLevel: step.lodIndex,
          radialSegments: step.sides,
          isBillboard: step.isBillboard,
        },
      },
      {
        nodeName: colNode.name,
        collider: {
          shape: {
            type: "capsule",
            height: capHeight,
            radiusTop: capRadius,
            radiusBottom: capRadius,
          },
          staticFriction: 0.36,
          dynamicFriction: 0.24,
          restitution: 0.46,
          collisionSystems: ["ammo_lods"],
          collideWithSystems: ["world_static"],
        },
      },
    );

    root.add(cart);
  }

  let tempAmmoGeos: THREE.BufferGeometry[] = [];
  let buffer: ArrayBuffer;
  try {
    enforceFlatShadingOnOpaqueMaterials(root);
    tempAmmoGeos = sanitizeExportSceneGeometries(root);
    root.updateMatrixWorld(true);
    buffer = await exportKhrGlb(root, specs);
  } finally {
    tempAmmoGeos.forEach((g) => g.dispose());
    chain.dispose();
    billboardRes.dispose();
    mats.dispose();
  }

  const validation = validateGlbBinary(buffer);
  return { buffer, validation };
}

export const exportAmmoLodsGlb = buildAmmoLodsGlbBuffer;
