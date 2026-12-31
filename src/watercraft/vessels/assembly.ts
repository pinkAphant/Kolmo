import * as THREE from "three";
import { computeCompositeMass } from "@khr3/cad/mechanics";
import {
    finalizeCadGeometry,
    makeChamferBox,
    makeLathe,
    makeNacaFoil,
    makeSweptTube,
    makeTaperedStrut,
    snapMacroScalar,
    snapMacroVec3,
    type NacaFoilOptions,
    type SharedCadOptions,
    type Vec2,
    type Vec3,
} from "@khr3/cad/mesh";
import { makeCleatGeometry, makeHelmWheelGeometry } from "@khr3/cad/fittings";
import { createHarlequinMaterialCache, type VesselMaterials } from "./materials.ts";
import type {
  CollisionCell,
  DisplacementCell,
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

export function flatGeometry(geometry: THREE.BufferGeometry, options?: SharedCadOptions): THREE.BufferGeometry {
  return finalizeCadGeometry(geometry, { flatShading: true, ...options });
}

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

function snapAnchors(anchors: VesselAnchors): VesselAnchors {
  const out: VesselAnchors = {};
  if (anchors.board) out.board = snapMacroVec3(anchors.board);
  if (anchors.helm) out.helm = snapMacroVec3(anchors.helm);
  if (anchors.helmStanding) out.helmStanding = snapMacroVec3(anchors.helmStanding);
  if (anchors.exit) out.exit = snapMacroVec3(anchors.exit);
  if (anchors.rider) out.rider = snapMacroVec3(anchors.rider);
  if (anchors.camera) out.camera = snapMacroVec3(anchors.camera);
  return out;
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
  readonly displacementCells: DisplacementCell[] = [];
  readonly collisionCells: CollisionCell[] = [];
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
    const finalized = geometry.getAttribute("_cadBary") ? geometry : finalizeCadGeometry(geometry);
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
    const homePosition: Vec3 = options.position ? snapMacroVec3(options.position) : [0, 0, 0];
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
      makeTaperedStrut(snapMacroVec3(start), snapMacroVec3(end), radius, endRadius, sides),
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
    const geo = makeSweptTube(points.map(snapMacroVec3), radius, {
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
    this.sockets.push({
      ...socket,
      position: snapMacroVec3(socket.position),
      clearanceM: snapMacroScalar(socket.clearanceM),
    });
  }

  displacement(cell: DisplacementCell): void {
    this.displacementCells.push({
      ...cell,
      vertices: cell.vertices.map(snapMacroVec3),
    });
  }

  collision(cell: CollisionCell): void {
    if (this.collisionCells.some((entry) => entry.id === cell.id)) {
      throw new Error(`Duplicate collision cell: ${cell.id}`);
    }
    this.collisionCells.push({
      ...cell,
      vertices: cell.vertices.map(snapMacroVec3),
    });
  }

  walk(id: string, partId: string, level: WalkSurface["level"], vertices: Vec3[]): void {
    this.walkSurfaces.push({ id, partId, level, vertices: vertices.map(snapMacroVec3) });
  }

  thruster(thruster: ThrusterSpec): void {
    this.thrusters.push({
      ...thruster,
      position: snapMacroVec3(thruster.position),
    });
  }

  thrusterPair(forwardId: string, reverseId: string, position: Vec3, diskRadiusM: number, maxThrust: number, boostMultiplier: number): void {
    const snappedPos = snapMacroVec3(position);
    this.thrusters.push(
      { id: forwardId, position: snappedPos, diskRadiusM, rotation: [Math.PI / 2, 0, 0], maxThrust, boostMultiplier },
      { id: reverseId, position: snappedPos, diskRadiusM, rotation: [-Math.PI / 2, 0, 0], maxThrust, reverse: true },
    );
  }

  rudder(rudder: HydroRudderSpec): void {
    if (this.rudders.some((entry) => entry.id === rudder.id)) throw new Error(`Duplicate rudder: ${rudder.id}`);
    this.rudders.push({
      ...rudder,
      position: snapMacroVec3(rudder.position),
    });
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
      displacementCells: this.displacementCells,
      collisionCells: this.collisionCells,
      walkSurfaces: this.walkSurfaces,
      anchors: snapAnchors(this.anchors),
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
export function applyAssemblyExplodeFactor(rig: VesselRig, factor: number): void {
  const t = THREE.MathUtils.clamp(factor, 0, 1);
  for (let i = 0; i < rig.parts.length; i += 1) {
    const part = rig.parts[i]!;
    const [hx, hy, hz] = part.homePosition;
    const [ox, oy, oz] = part.explodeOffset;
    part.mesh.position.set(hx + ox * t, hy + oy * t, hz + oz * t);
  }
}

/** Immediate convenience setter for exploded state. Collider, socket, mass, and thrust coordinates stay assembled. */
export function setAssemblyExploded(rig: VesselRig, exploded: boolean, spacing = 1): void {
  applyAssemblyExplodeFactor(rig, exploded ? Math.max(0, spacing) : 0);
}
