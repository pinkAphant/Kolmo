/** The ecctrl tunes an aircraft's scene carries: ground handling with wheels, drone or flight control with thrusters. */
import type { CarConfigType, DroneConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { FlightConfig } from '../cad/bundle.ts';
import { buildEcctrlVehicleTune } from '../cad/index.ts';
import type { BuiltVehicleRig } from './vehicleBuilder.ts';

export interface FlightSceneTune {
  tune?: Partial<CarConfigType>;
  droneTune?: Partial<DroneConfigType>;
  flightTune?: Partial<FlightConfig>;
}

export function buildEcctrlSceneTune(
  rig: BuiltVehicleRig
): {
  tune?: Partial<CarConfigType>;
  droneTune?: Partial<DroneConfigType>;
  flightTune?: Partial<FlightConfig>;
} {
  const wheelCount = rig.wheels.length;
  const thrusterCount = rig.thrusters.length;

  const tune: Partial<CarConfigType> | undefined =
    wheelCount > 0 ? buildEcctrlVehicleTune(rig.engineHp) : undefined;

  const droneTune: Partial<DroneConfigType> | undefined =
    rig.droneTune ??
    (thrusterCount >= 2 && !rig.flightTune
      ? {
          controlMode: 'VELOCITY',
          maxYawRate: 2.4,
          maxHorizSpeed: 32,
          maxVertSpeed: 10,
          maxTiltAngle: Math.round((Math.PI / 4) * 1000) / 1000,
          airDragFactor: 0.2,
          TILT_P: 15,
          TILT_D: 3,
          YAW_VEL_P: 4.5,
          HORIZ_VEL_P: 1.2,
          VERT_VEL_P: 2.2,
        }
      : undefined);

  const flightTune: Partial<FlightConfig> | undefined = rig.flightTune;

  return {
    ...(tune ? { tune } : {}),
    ...(droneTune ? { droneTune } : {}),
    ...(flightTune ? { flightTune } : {}),
  };
}
