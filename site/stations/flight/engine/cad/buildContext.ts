import type * as THREE from 'three';
import type { KhrDroneConfig, KhrFlightConfig } from 'station-khr3';
import type {
  ArchetypeSpec,
  ChassisColliderBox,
  EcctrlPropellerMeta,
  EcctrlWheelMeta,
  KhrJointSpec,
  VehicleLoadout,
} from '../vehicleSpecs';
import type { VacantSocketPreview } from '../vehicleBuilder';
import type { CraftMaterialPalette } from './cadMaterials';

export interface VehicleBuildContext {
  spec: ArchetypeSpec;
  loadout: VehicleLoadout;
  mats: CraftMaterialPalette;
  flat: boolean;
  fS: number;
  wS: number;
  liftY: number;
  tScale: number;
  boostMult: number;
  root: THREE.Group;
  chassisGroup: THREE.Group;
  joints: KhrJointSpec[];
  wheels: EcctrlWheelMeta[];
  thrusters: EcctrlPropellerMeta[];
  chassisColliders: ChassisColliderBox[];
  vacantSockets: VacantSocketPreview[];
  registerPart: (
    obj: THREE.Object3D,
    massKg: number,
    center: [number, number, number],
    articulated?: boolean
  ) => void;
  addSocket: (name: string, pos: [number, number, number], color: number) => void;
  addGearWheel: (
    name: string,
    wx: number,
    wy: number,
    wz: number,
    steer: boolean,
    drive: boolean,
    scaleR?: number
  ) => void;
  addThrusterNode: (meta: EcctrlPropellerMeta, node: THREE.Object3D) => void;
}

export interface ArchetypeGeometryResult {
  chassisBoxSize: [number, number, number];
  chassisBoxCenter: [number, number, number];
  aeroCenter?: [number, number, number];
  droneTune?: Partial<KhrDroneConfig>;
  flightTune?: Partial<KhrFlightConfig>;
}
