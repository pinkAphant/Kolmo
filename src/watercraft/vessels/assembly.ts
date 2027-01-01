import * as THREE from "three";
import { computeCompositeMass } from "@khr3/cad/mechanics";
import { type NacaFoilOptions, type SharedCadOptions, type Vec2, type Vec3 } from "@khr3/cad/mesh";
import { createHarlequinMaterialCache, type VesselMaterials } from "./materials.ts";
import type {
  HydroRudderSpec,
  PartActuation,
  PartRole,
  Socket,
  ThrusterSpec,
  VesselAnchors,
  VesselPart,
  VesselRig,
  VesselSpec,
  WalkSurface,
} from "./types.ts";
import { makeChamferBox, makeCleatGeometry, makeHelmWheelGeometry, makeLathe, makeNacaFoil, makeSweptTube, makeTaperedStrut } from "../../cad/meshSolids.ts";
import { SolidGeometry, type Vec3 as SolidVec3 } from "../../cad/solidRecorder.ts";


export interface AddPartOptions {
  kitTag?: string;
  collider?: boolean;
  trimesh?: boolean;
  walkable?: boolean;
  socketId?: string;
  variantId?: string;
  position?: Vec3;
  rotation?: Vec3;
  explodeOffset?: Vec3;
  actuation?: PartActuation;
}

function defaultExplodeVector(role: PartRole, localCom: Vec3, index: number): Vec3 {
  const [x, y, z] = localCom;
  const side = Math.abs(x) > 0.08 ? Math.sign(x) : 0;
  switch (role) {
    case "hull":
      return [side * 0.46, y < -0.15 ? -0.38 : 0.06, Math.abs(z) > 0.8 ? Math.sign(z) * 0.24 : 0];
    case "deck":
      return [side * 0.16, 0.42, z * 0.04];
    case "glazing":
      return [side * 0.34, 0.56, 0.18];
    case "propulsion":
      return [side * 0.28, -0.34, -0.52];
    case "rigging":
    case "sail":
      return [side * 0.24, 0.68, z * 0.05];
    case "fender":
      return [side !== 0 ? side * 0.58 : 0, 0.14, Math.sign(z || 1) * 0.3];
    case "furniture":
      return [side * 0.32, 0.5, z * 0.06];
    case "hardware":
      return [side * 0.4, 0.46, Math.abs(z) > 0.4 ? Math.sign(z) * 0.25 : 0];
    case "interior":
    default: {
      if (side !== 0 || Math.abs(z) > 0.15) {
        return [side * 0.34, 0.32, Math.sign(z) * 0.16];
      }
      const angle = index * 2.399963229728653;
      return [Math.cos(angle) * 0.25, 0.38, Math.sin(angle) * 0.25];
    }
  }
}

export function vesselMass(parts: VesselPart[]): VesselRig["mass"] {
  const summary = computeCompositeMass(
    parts.map(part => ({ name: part.id, massKg: part.massKg, center: [...part.centerOfMass] })),
  );
  return { massKg: summary.totalMassKg, centerOfMass: summary.centerOfMass };
}

export class VesselAssembly {
  constructionPoints?: VesselRig["constructionPoints"];
  readonly root = new THREE.Group();
  readonly parts: VesselPart[] = [];
  readonly sockets: Socket[] = [];
  /** Shared control surfaces that hull panels thicken, in asset coordinates. */
  readonly surfaces = new Map<string, { positions: SolidVec3[]; triangles: [number, number, number][]; faceTags: string[] }>();
  /** Volumes only the physics sees: buoyancy cells and walking ramps. */
  readonly volumes: { id: string; geometry: SolidGeometry; kind: "displacement" | "collision" }[] = [];
  readonly walkSurfaces: WalkSurface[] = [];
  readonly thrusters: ThrusterSpec[] = [];
  readonly rudders: HydroRudderSpec[] = [];
  readonly features: string[] = [];
  anchors: VesselAnchors = {};
  private waterMaskGeo: THREE.BufferGeometry | null = null;
  private readonly getHarlequinMaterial: (partId: string, role: PartRole, kitTag?: string) => THREE.MeshPhysicalMaterial;

  constructor(
    readonly spec: VesselSpec,
    readonly loadout: Readonly<Record<string, string>> = {},
  ) {
    this.root.name = `${spec.id}-assembly`;
    this.getHarlequinMaterial = createHarlequinMaterialCache(spec.id);
  }

  setWaterMask(geometry: THREE.BufferGeometry | null): void {
    if (this.waterMaskGeo && this.waterMaskGeo !== geometry) {
      this.waterMaskGeo.dispose();
    }
    this.waterMaskGeo = geometry;
  }

  add(
    id: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    role: PartRole,
    massKg: number,
    options: AddPartOptions = {},
  ): VesselPart {
    if (this.parts.some((part) => part.id === id)) throw new Error(`Duplicate part: ${id}`);
    if (!(geometry instanceof SolidGeometry)) throw new TypeError(`Part "${id}" was not drawn from CAD solids`);
    const finalized = geometry;
    finalized.computeBoundingBox();
    const bounds = finalized.boundingBox ?? new THREE.Box3();
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const harlequinMaterial = this.getHarlequinMaterial(id, role, options.kitTag);
    if (!material.transparent && "flatShading" in material) {
      (material as THREE.MeshStandardMaterial).flatShading = true;
    }
    const mesh = new THREE.Mesh(finalized, material);
    mesh.name = id;
    const isTransparentGlazing = role === "glazing" && (material as THREE.MeshPhysicalMaterial).transparent === true;
    mesh.renderOrder = isTransparentGlazing ? 4 : 1;
    mesh.castShadow = !isTransparentGlazing;
    mesh.receiveShadow = !isTransparentGlazing;
    const homePosition: Vec3 = options.position ? (options.position) : [0, 0, 0];
    mesh.position.set(homePosition[0], homePosition[1], homePosition[2]);
    if (options.rotation) {
      mesh.rotation.set(options.rotation[0], options.rotation[1], options.rotation[2]);
      center.applyEuler(mesh.rotation);
    }
    this.root.add(mesh);
    const centerOfMass: Vec3 = [
      center.x + homePosition[0],
      center.y + homePosition[1],
      center.z + homePosition[2],
    ];
    const part: VesselPart = {
      id,
      role,
      kitTag: options.kitTag,
      mesh,
      marineMaterial: material,
      harlequinMaterial,
      massKg,
      centerOfMass,
      size: [Math.max(size.x, 0.01), Math.max(size.y, 0.01), Math.max(size.z, 0.01)],
      homePosition,
      explodeOffset: options.explodeOffset ?? defaultExplodeVector(role, centerOfMass, this.parts.length),
      actuation: options.actuation,
      socketId: options.socketId,
      variantId: options.variantId,
      collider: options.collider ?? (role === "hull" || role === "deck" || role === "interior"),
      trimesh: options.trimesh ?? (this.spec.boardable && role === "hull"),
      walkable: options.walkable ?? false,
    };
    this.parts.push(part);
    return part;
  }

  box(
    id: string,
    center: Vec3,
    size: Vec3,
    material: THREE.Material,
    role: PartRole,
    massKg: number,
    options: AddPartOptions & { bevelM?: number } = {},
  ): VesselPart {
    const geometry = makeChamferBox(size, options.bevelM);
    const part = this.add(id, geometry, material, role, massKg, { ...options, position: center });
    part.boxSize = size;
    return part;
  }

  strut(
    id: string,
    start: Vec3,
    end: Vec3,
    radius: number,
    material: THREE.Material,
    role: PartRole,
    massKg: number,
    endRadius = radius,
    sides = 10,
    options: AddPartOptions = {},
  ): VesselPart {
    return this.add(
      id,
      makeTaperedStrut(start, end, radius, endRadius, sides),
      material,
      role,
      massKg,
      {
        collider: false,
        ...options,
      },
    );
  }

  tube(
    id: string,
    points: readonly Vec3[],
    radius: number,
    material: THREE.Material,
    role: PartRole,
    massKg: number,
    options: AddPartOptions & { tubularSegments?: number; radialSegments?: number; closed?: boolean } = {},
  ): VesselPart {
    const geo = makeSweptTube(points, radius, {
      tubularSegments: options.tubularSegments,
      radialSegments: options.radialSegments,
      closed: options.closed,
    });
    return this.add(id, geo, material, role, massKg, { collider: false, ...options });
  }

  lathe(
    id: string,
    profile: readonly Vec2[],
    sides: number,
    material: THREE.Material,
    role: PartRole,
    massKg: number,
    options: AddPartOptions & { cad?: SharedCadOptions } = {},
  ): VesselPart {
    return this.add(id, makeLathe(profile, sides, options.cad), material, role, massKg, {
      collider: false,
      ...options,
    });
  }

  foil(
    id: string,
    foilOpts: NacaFoilOptions,
    material: THREE.Material,
    role: PartRole,
    massKg: number,
    options: AddPartOptions = {},
  ): VesselPart {
    return this.add(id, makeNacaFoil(foilOpts), material, role, massKg, { collider: false, ...options });
  }

  cleat(
    id: string,
    position: Vec3,
    material: THREE.Material,
    lengthM = 0.18,
    yawRad = 0,
  ): VesselPart {
    return this.add(id, makeCleatGeometry(lengthM), material, "hardware", 0.35, {
      kitTag: "cleat",
      collider: false,
      position,
      rotation: [0, yawRad, 0],
    });
  }

  helmWheel(
    id: string,
    position: Vec3,
    material: THREE.Material,
    radiusM = 0.2,
    tiltX = 0.32,
    spokes = 5,
    woodenHandles = false,
  ): VesselPart {
    return this.add(id, makeHelmWheelGeometry(radiusM, spokes, woodenHandles), material, "hardware", 1.8, {
      kitTag: "steering",
      collider: false,
      position,
      rotation: [tiltX, 0, 0],
      actuation: { kind: "steer-roll", axis: "z", gain: -1.35 },
    });
  }

  navLamps(portPos: Vec3, starboardPos: Vec3, materials: VesselMaterials, scale = 1): void {
    const housingSize: Vec3 = [0.055 * scale, 0.048 * scale, 0.085 * scale];
    const lensSize: Vec3 = [0.032 * scale, 0.03 * scale, 0.052 * scale];
    this.box("nav-housing-port", portPos, housingSize, materials.trim, "hardware", 0.25, { collider: false });
    this.box(
      "nav-lens-port",
      [portPos[0] + 0.018 * scale, portPos[1], portPos[2] + 0.01 * scale],
      lensSize,
      materials.lampPort,
      "glazing",
      0.08,
      { collider: false },
    );
    this.box("nav-housing-stbd", starboardPos, housingSize, materials.trim, "hardware", 0.25, { collider: false });
    this.box(
      "nav-lens-stbd",
      [starboardPos[0] - 0.018 * scale, starboardPos[1], starboardPos[2] + 0.01 * scale],
      lensSize,
      materials.lampStarboard,
      "glazing",
      0.08,
      { collider: false },
    );
  }

  socket(socket: Socket): void {
    if (this.sockets.some((entry) => entry.id === socket.id)) throw new Error(`Duplicate socket: ${socket.id}`);
    this.sockets.push({ ...socket });
  }

  /**
   * A volume that only the physics sees: a buoyancy cell or a walking ramp. khr3 CAD has no solid
   * without a mesh, so these are drawn fully transparent.
   */
  volume(id: string, geometry: SolidGeometry, kind: "displacement" | "collision"): void {
    if (this.volumes.some((entry) => entry.id === id)) throw new Error(`Duplicate volume: ${id}`);
    this.volumes.push({ id, geometry, kind });
  }

  walk(id: string, partId: string, level: WalkSurface["level"], vertices: Vec3[]): void {
    this.walkSurfaces.push({ id, partId, level, vertices });
  }

  thruster(thruster: ThrusterSpec): void {
    this.thrusters.push({ ...thruster });
  }

  thrusterPair(forwardId: string, reverseId: string, position: Vec3, diskRadiusM: number, maxThrust: number, boostMultiplier: number): void {
    this.thrusters.push(
      { id: forwardId, position, diskRadiusM, rotation: [Math.PI / 2, 0, 0], maxThrust, boostMultiplier },
      { id: reverseId, position, diskRadiusM, rotation: [-Math.PI / 2, 0, 0], maxThrust, reverse: true },
    );
  }

  rudder(rudder: HydroRudderSpec): void {
    if (this.rudders.some((entry) => entry.id === rudder.id)) throw new Error(`Duplicate rudder: ${rudder.id}`);
    this.rudders.push({ ...rudder });
  }

  finish(): VesselRig {
    const loadout = { ...this.loadout };
    const span = Math.max(1.4, Math.min(3.8, this.spec.dimensions.length * 0.22));
    for (const part of this.parts) {
      part.explodeOffset = [
        part.explodeOffset[0] * span,
        part.explodeOffset[1] * span,
        part.explodeOffset[2] * span,
      ];
    }
    return {
      spec: this.spec,
      constructionPoints: this.constructionPoints,
      root: this.root,
      parts: this.parts,
      sockets: this.sockets,
      surfaces: this.surfaces,
      volumes: this.volumes,
      walkSurfaces: this.walkSurfaces,
      anchors: { ...this.anchors },
      mass: vesselMass(this.parts),
      loadout,
      loadoutKey: JSON.stringify(loadout),
      thrusters: this.thrusters,
      rudders: this.rudders,
      waterMaskGeometry: this.waterMaskGeo,
      features: this.features,
    };
  }
}

/** Smoothly applies normalized exploded-view separation `factor` (`[0..1]`) to render meshes only. */
