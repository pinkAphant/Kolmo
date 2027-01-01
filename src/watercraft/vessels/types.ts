import * as THREE from "three";
import type { SolidGeometry, Vec3 as SolidVec3 } from "../../cad/solidRecorder.ts";
import type { Vec3 } from "@khr3/cad/mesh";

export type VesselKitTag = string;

export type VesselId =
  | "yacht"
  | "canoe"
  | "kayak"
  | "fishing"
  | "speed"
  | "pwc"
  | "sailboat"
  | "classic"
  | "tug"
  | "bodyboard"
  | "surfboard"
  | "tube";
export type VesselFamily = "yacht" | "paddle" | "motorboat" | "personal" | "sailing" | "classic" | "workboat";
export type PartRole =
  | "hull"
  | "deck"
  | "interior"
  | "furniture"
  | "hardware"
  | "propulsion"
  | "rigging"
  | "sail"
  | "fender"
  | "glazing";

export type VesselFinishMode = "marine" | "harlequin";

export interface PartActuation {
  kind: "steer-yaw" | "steer-roll" | "prop-spin" | "radar-spin";
  axis?: "x" | "y" | "z";
  gain?: number;
  steerYawGain?: number;
}

export interface VesselSpec {
  id: VesselId;
  family: VesselFamily;
  label: string;
  description: string;
  dimensions: { length: number; width: number; height: number };
  designMassKg: number;
  boardable: boolean;
  palette: Record<string, string>;
}

export interface MassItem {
  id: string;
  massKg: number;
  position: Vec3;
  size: Vec3;
}

export interface MassProperties {
  inertiaDiagonal?: Vec3;
  massKg: number;
  centerOfMass: Vec3;
}

export type VesselLoadout = Readonly<Record<string, string | undefined>>;

export interface VesselPart {
  id: string;
  role: PartRole;
  kitTag?: string;
  mesh: THREE.Mesh;
  marineMaterial: THREE.Material;
  harlequinMaterial: THREE.Material;
  massKg: number;
  centerOfMass: Vec3;
  size: Vec3;
  homePosition: Vec3;
  explodeOffset: Vec3;
  actuation?: PartActuation;
  socketId?: string;
  variantId?: string;
  collider: boolean;
  /** Dimensions in mesh space before cosmetic edge bevels. */
  boxSize?: Vec3;
  trimesh?: boolean;
  walkable: boolean;
}

export interface Socket {
  id: string;
  position: Vec3;
  normal: Vec3;
  kind: "hull" | "deck" | "seat" | "helm" | "motor" | "mast" | "door" | "fitting" | "rider";
  clearanceM: number;
}

export interface WalkSurface {
  id: string;
  partId: string;
  level: "lower" | "main" | "upper" | "flybridge";
  vertices: Vec3[];
}

export interface VesselAnchors {
  board?: Vec3;
  helm?: Vec3;
  helmStanding?: Vec3;
  exit?: Vec3;
  rider?: Vec3;
  camera?: Vec3;
}

export interface ThrusterSpec {
  id: string;
  position: Vec3;
  rotation: Vec3;
  direction?: Vec3;
  maxThrust: number;
  diskRadiusM?: number;
  reverse?: boolean;
  boostMultiplier?: number;
}

/**
 * Finite-span 3D lifting-surface hydrodynamic control surface (stern rudder, Kort rudder,
 * steerable outboard lower unit, or vectored waterjet vane).
 */
export interface HydroRudderSpec {
  id: string;
  partId: string;
  /** Local rudder stock hinge axis center in SI meters (snapped to dyadic grid). */
  position: Vec3;
  /** Wetted planform area `S` in m^2. */
  areaM2: number;
  /** Effective geometric aspect ratio `b^2 / S`. */
  aspectRatio: number;
  /** Maximum deflection angle in radians at full steering input (`|steer| = 1`). */
  maxDeflectionRad: number;
  /** Fraction `[0..1]` of forward propeller thrust bathing this rudder in prop-wash slipstream. */
  propWashShare?: number;
  /** Propeller disk area `A_disk` in m^2 for actuator-disk slipstream velocity computation. */
  propDiskAreaM2?: number;
  /** Vertical half-span radius in meters used for continuous wave-surface submersion gating. */
  submersionRadiusM?: number;
  /** Deflection sign (`+1` standard stern rudder where trailing edge swings into turn). */
  steerSign?: 1 | -1;
}

export interface VesselRig {
  constructionPoints?: import("../../cad/bundle.ts").ConstructionPoints;
  spec: VesselSpec;
  root: THREE.Group;
  parts: VesselPart[];
  sockets: Socket[];
  /** Shared control surfaces that hull panels thicken, in asset coordinates. */
  surfaces: ReadonlyMap<string, { positions: SolidVec3[]; triangles: [number, number, number][]; faceTags: string[] }>;
  /** Volumes only the physics sees: buoyancy cells and walking ramps. */
  volumes: readonly { id: string; geometry: SolidGeometry; kind: "displacement" | "collision" }[];
  walkSurfaces: WalkSurface[];
  anchors: VesselAnchors;
  mass: MassProperties;
  loadout: Readonly<Record<string, string>>;
  loadoutKey: string;
  thrusters: ThrusterSpec[];
  rudders: HydroRudderSpec[];
  waterMaskGeometry: THREE.BufferGeometry | null;
  features: string[];
}
