import type * as THREE from 'three';
import type { DroneConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { FlightConfig } from '../cad/bundle.ts';
import type {
  ArchetypeSpec,
  ChassisColliderBox,
  EcctrlPropellerMeta,
  EcctrlWheelMeta,
  KhrJointSpec,
  VehicleLoadout,
} from './vehicleSpecs.ts';
import type { VacantSocketPreview } from './vehicleBuilder.ts';
import type { CraftMaterialPalette } from './craftMaterials.ts';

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
  addThrusterNode: (meta: EcctrlPropellerMeta, node: THREE.Object3D, parent?: THREE.Object3D) => void;
}

export interface ArchetypeGeometryResult {
  spanPoint: [number, number, number];
  nosePoint: [number, number, number];
  chassisBoxSize: [number, number, number];
  chassisBoxCenter: [number, number, number];
  aeroCenter?: [number, number, number];
  droneTune?: Partial<DroneConfigType>;
  flightTune?: Partial<FlightConfig>;
}
