import { spec as pickup } from './archetypes/pickup.ts';
import { spec as pickupExt } from './archetypes/pickupExt.ts';
import { spec as car2DoorTrunk } from './archetypes/car2DoorTrunk.ts';
import { spec as car4DoorTrunk } from './archetypes/car4DoorTrunk.ts';
import { spec as minivan } from './archetypes/minivan.ts';
import { spec as suv4Door } from './archetypes/suv4Door.ts';
import { DEFAULT_WHEEL_PUCK } from '../../cad/index.ts';
import type { ArchetypeSpec, VehicleArchetypeId, VehicleLoadout } from './specs/types.ts';

export * from './specs/types.ts';
export * from './specs/palettes.ts';

export const ARCHETYPE_SPECS: Record<VehicleArchetypeId, ArchetypeSpec> = {
  pickup,
  'pickup-ext': pickupExt,
  'car-2door-trunk': car2DoorTrunk,
  'car-4door-trunk': car4DoorTrunk,
  minivan,
  'suv-4door': suv4Door,
};

export const DEFAULT_LOADOUT: VehicleLoadout = {
  archetype: 'pickup',
  finish: 'cad-harlequin',
  flatShading: true,
  drivetrain: 'rwd',
  wheelPuck: { ...DEFAULT_WHEEL_PUCK },
  wheelbaseScale: 1.0,
  trackScale: 1.0,
  rideHeightM: 0.0,
  suspensionTravelM: 0.36,
  dualExhaust: false,
  moonroof: false,
  fenderFlares: false,
  addThrusters: false,
  thrusterThrustN: 8500,
  seatStyle: 'bucket',
  mirrorStyle: 'stock',
  hullShape: undefined,
  bodyColorHex: undefined,
  shape: undefined,
  customShapes: [],
};
