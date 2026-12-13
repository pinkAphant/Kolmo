import type { KhrFlightConfig } from '@khr3/core';
import { DEFAULT_WHEEL_PUCK } from './wheelMaker.ts';

export type VehicleArchetypeId =
  | 'helicopter'
  | 'quad-drone'
  | 'prop-plane'
  | 'supersonic-jet'
  | 'starfighter'
  | 'jetpack';

export type FinishPresetId = 'cad-harlequin' | 'factory-gloss' | 'matte-primer' | 'studio-flat';
export type WheelPresetId = 'steelie' | 'rally' | 'five-spoke' | 'turbofan' | 'beadlock' | 'lunar-mesh';
export type ExportForwardAxis = '+Z' | '-Z';
export type GarageMode = 'build' | 'trace' | 'paint' | 'test';
export type PartOffsetMap = Record<string, [number, number, number]>;
export type FlightEnvironmentMode = '1g-atmo' | '0g-vacuum';

export type VehicleSemanticRole =
  | 'chassis'
  | 'canopy'
  | 'door_fl'
  | 'door_fr'
  | 'door_rl'
  | 'door_rr'
  | 'door_slide_l'
  | 'door_slide_r'
  | 'cargo_ramp'
  | 'flap_l'
  | 'flap_r'
  | 'hood'
  | 'tailgate'
  | 'trunk'
  | 'moonroof'
  | 'glass'
  | 'wheel'
  | 'propeller'
  | 'booster'
  | 'thruster'
  | 'mirror'
  | 'steering_wheel'
  | 'shifter'
  | 'seat'
  | 'bumper'
  | 'static_part';

export interface WheelPuckSpec {
  preset?: WheelPresetId;
  sides: number;
  radius: number;
  width: number;
  rimRatio: number;
  cullInnerBackface: boolean;
}

export interface VehicleLoadout {
  archetype: VehicleArchetypeId;
  finish: FinishPresetId;
  drivetrain: 'rwd' | 'fwd' | 'awd';
  wheelPuck: WheelPuckSpec;
  wingspanScale: number;
  fuselageScale: number;
  rideHeightM: number;
  suspensionTravelM: number;
  rotorBladeCount: number;
  landingGear: boolean;
  wingtipPods: boolean;
  addRcsPods: boolean;
  boostMultiplier: number;
  thrusterScale: number;
  seatStyle: 'bucket' | 'bench';
}

export interface ChassisColliderBox {
  name: string;
  size: [number, number, number];
  center: [number, number, number];
  rotation?: [number, number, number];
}

export interface KhrJointSpec {
  nodeName: string;
  connectedNodeName: string;
  role: VehicleSemanticRole;
  kind: 'revolute' | 'prismatic' | 'fixed';
  axis: [number, number, number];
  limits: [number, number];
  stiffness: number;
  damping: number;
  driveMode?: 'force' | 'acceleration';
  massKg: number;
  breakawayImpulseNs: number;
  colliderSize?: [number, number, number];
}

export interface MassSummary {
  totalMassKg: number;
  chassisMassKg: number;
  centerOfMass: [number, number, number];
  /** Explicit design-constraint adjustments applied to requested part masses. */
  clampWarnings?: string[];
}

export interface EcctrlWheelMeta {
  name: string;
  position: [number, number, number];
  radius: number;
  width: number;
  travel: number;
  sag: number;
  steer: boolean;
  drive: boolean;
  brake: boolean;
  driveTorqueWeight?: number;
  tireGripFactor?: number;
}

export interface EcctrlPropellerMeta {
  name: string;
  position: [number, number, number];
  rotation: [number, number, number];
  maxThrust: number;
  torqueRatio: number;
  invertThrust: boolean;
  invertTorque: boolean;
  spinVisual: boolean;
  boostMultiplier?: number;
  idleSpin?: number;
  roleTag?: 'main_rotor' | 'tail_rotor' | 'propeller' | 'booster' | 'rcs';
}

export interface GlbValidationReport {
  valid: boolean;
  errors: string[];
}

export interface ImportGateConfig {
  fileName: string;
  rawBuffer: ArrayBuffer;
  rotDeg: [number, number, number];
  targetLengthM: number;
  useOriginalUv: boolean;
  rawSizeM: [number, number, number];
  rawTriCount?: number;
  maxTargetTris?: number;
}

export interface PaintPartEntry {
  id: number;
  name: string;
  role: VehicleSemanticRole;
  colorHex: string;
  visible: boolean;
  locked?: boolean;
  triCount: number;
}

export interface ArchetypeSpec {
  id: VehicleArchetypeId;
  label: string;
  shortLabel: string;
  category: 'rotorcraft' | 'fixed-wing' | 'spacecraft' | 'personal';
  controlMode: 'VELOCITY' | 'FLIGHT' | '6DOF';
  defaultEnv: FlightEnvironmentMode;
  lengthM: number;
  wingspanM: number;
  heightM: number;
  baseMassKg: number;
  engineHp: number;
  flightTune?: Partial<KhrFlightConfig>;
}

export const ARCHETYPE_SPECS: Record<VehicleArchetypeId, ArchetypeSpec> = {
  helicopter: {
    id: 'helicopter',
    label: 'Light Scout Rotorcraft',
    shortLabel: 'Heli',
    category: 'rotorcraft',
    controlMode: 'VELOCITY',
    defaultEnv: '1g-atmo',
    lengthM: 6.4,
    wingspanM: 2.4,
    heightM: 2.35,
    baseMassKg: 860,
    engineHp: 420,
  },
  'quad-drone': {
    id: 'quad-drone',
    label: 'Heavy Cargo Quadrotor',
    shortLabel: 'Drone',
    category: 'rotorcraft',
    controlMode: 'VELOCITY',
    defaultEnv: '1g-atmo',
    lengthM: 2.8,
    wingspanM: 2.8,
    heightM: 0.95,
    baseMassKg: 240,
    engineHp: 180,
  },
  'prop-plane': {
    id: 'prop-plane',
    label: 'STOL Utility Bush Plane',
    shortLabel: 'Bush Plane',
    category: 'fixed-wing',
    controlMode: 'FLIGHT',
    defaultEnv: '1g-atmo',
    lengthM: 6.2,
    wingspanM: 8.6,
    heightM: 1.95,
    baseMassKg: 680,
    engineHp: 310,
    flightTune: {
      controlMode: 'FLIGHT',
      wingArea: 16.8,
      aspectRatio: 7.2,
      liftSlope: 5.5,
      zeroLiftDrag: 0.026,
      stallAngle: 0.35,
      airDensity: 1.225,
      aeroCenterOffset: [0, 0.25, -0.18],
      maxPitchRate: 2.1,
      maxRollRate: 2.8,
      maxYawRate: 1.4,
      rateP: 5.5,
      turnCoordGain: 0.9,
      controlAuthorityTorque: 1.25,
    },
  },
  'supersonic-jet': {
    id: 'supersonic-jet',
    label: 'Delta Supersonic Spaceplane',
    shortLabel: 'Spaceplane',
    category: 'fixed-wing',
    controlMode: 'FLIGHT',
    defaultEnv: '1g-atmo',
    lengthM: 7.8,
    wingspanM: 6.8,
    heightM: 1.85,
    baseMassKg: 1180,
    engineHp: 680,
    flightTune: {
      controlMode: 'FLIGHT',
      wingArea: 22.0,
      aspectRatio: 4.6,
      liftSlope: 4.8,
      zeroLiftDrag: 0.018,
      stallAngle: 0.38,
      airDensity: 1.225,
      aeroCenterOffset: [0, 0.05, -0.28],
      maxPitchRate: 2.6,
      maxRollRate: 3.8,
      maxYawRate: 1.6,
      rateP: 6.0,
      turnCoordGain: 0.85,
      controlAuthorityTorque: 1.35,
      baseControlTorque: 0.45,
    },
  },
  starfighter: {
    id: 'starfighter',
    label: '6DOF Space Interceptor',
    shortLabel: 'Starfighter',
    category: 'spacecraft',
    controlMode: '6DOF',
    defaultEnv: '0g-vacuum',
    lengthM: 6.8,
    wingspanM: 5.6,
    heightM: 1.65,
    baseMassKg: 940,
    engineHp: 520,
    flightTune: {
      controlMode: '6DOF',
      wingArea: 14.0,
      liftSlope: 4.2,
      zeroLiftDrag: 0.022,
      stallAngle: 0.34,
      airDensity: 0,
      aeroCenterOffset: [0, 0, -0.2],
      maxPitchRate: 3.2,
      maxRollRate: 4.2,
      maxYawRate: 3.0,
      rateP: 5.0,
      linearDamping6DOF: 0.08,
    },
  },
  jetpack: {
    id: 'jetpack',
    label: 'Twin-Bell Vector Jetpack',
    shortLabel: 'Jetpack',
    category: 'personal',
    controlMode: 'VELOCITY',
    defaultEnv: '1g-atmo',
    lengthM: 1.15,
    wingspanM: 1.25,
    heightM: 1.35,
    baseMassKg: 115,
    engineHp: 140,
    flightTune: {
      controlMode: '6DOF',
      wingArea: 1.2,
      airDensity: 0,
      maxPitchRate: 3.4,
      maxRollRate: 3.8,
      maxYawRate: 3.4,
      rateP: 5.0,
      linearDamping6DOF: 0.12,
    },
  },
};

export const DEFAULT_LOADOUT: VehicleLoadout = {
  archetype: 'helicopter',
  finish: 'cad-harlequin',
  drivetrain: 'awd',
  wheelPuck: { ...DEFAULT_WHEEL_PUCK, radius: 0.26, width: 0.16, sides: 12 },
  wingspanScale: 1.0,
  fuselageScale: 1.0,
  rideHeightM: 0.0,
  suspensionTravelM: 0.28,
  rotorBladeCount: 4,
  landingGear: true,
  wingtipPods: true,
  addRcsPods: true,
  boostMultiplier: 1.6,
  thrusterScale: 1.0,
  seatStyle: 'bucket',
};

export const HARLEQUIN_PALETTE: Record<string, number> = {
  chassis: 0x22262e,
  undertray: 0x181b22,
  nose_cone: 0x2e64c2,
  radome_tip: 0x1e222a,
  fuselage_fore: 0x2899b8,
  fuselage_mid: 0x35b8bf,
  fuselage_aft: 0x267399,
  spine_dorsal: 0x4b5d78,
  intake_lip: 0xc8cfd8,
  nacelle: 0x6f4bb8,
  tail_boom: 0x8b4cc2,
  wing_main: 0x28864b,
  wing_tip: 0xf59e0b,
  wing_flap: 0xe66525,
  tail_fin: 0xf0b829,
  canopy_frame: 0xc92e28,
  door_front: 0xd63b30,
  cargo_ramp: 0xbf388e,
  rotor_hub: 0xe89611,
  rotor_cuff: 0x475569,
  rotor_blade: 0xdfe6ef,
  nozzle_bell: 0xea6815,
  nozzle_collar: 0x525b68,
  rcs_pod: 0x38bdf8,
  skid_strut: 0x64748b,
  oleo_chrome: 0xe2e8f0,
  pylon_pod: 0xd94e9a,
  interior_tub: 0x1d2026,
  interior_seat: 0x5f6672,
  interior_bolster: 0x3a3f48,
  interior_dash: 0x2b3038,
  interior_mfd: 0x06b6d4,
  interior_stick: 0x7ec234,
  fuel_tank: 0xd97706,
  engine: 0xb91c1c,
  nav_port: 0xef4444,
  nav_stbd: 0x22c55e,
};

export function resolvePanelColor(
  slot: keyof typeof HARLEQUIN_PALETTE,
  finish: FinishPresetId
): number {
  if (finish === 'cad-harlequin') return HARLEQUIN_PALETTE[slot] ?? 0x71717a;

  if (slot === 'nav_port' || slot === 'nav_stbd' || slot === 'oleo_chrome' || slot.startsWith('interior_')) {
    return HARLEQUIN_PALETTE[slot] ?? 0x71717a;
  }

  if (finish === 'matte-primer') {
    if (slot === 'chassis' || slot === 'undertray' || slot === 'radome_tip') return 0x202329;
    if (slot === 'skid_strut' || slot === 'nozzle_bell' || slot === 'nozzle_collar' || slot === 'rotor_cuff') return 0x363b44;
    if (slot === 'rotor_blade' || slot === 'intake_lip') return 0xa1a8b3;
    if (slot === 'wing_tip' || slot === 'wing_flap' || slot === 'tail_fin') return 0x9ca3af;
    if (slot === 'spine_dorsal' || slot === 'fuselage_aft' || slot === 'nacelle') return 0x5f6670;
    return 0x7a818c;
  }

  if (finish === 'studio-flat') {
    if (slot === 'chassis' || slot === 'undertray' || slot === 'radome_tip') return 0x1f242d;
    if (slot === 'skid_strut' || slot === 'nozzle_bell' || slot === 'nozzle_collar' || slot === 'rotor_cuff') return 0x3b4351;
    if (slot === 'rotor_blade' || slot === 'intake_lip') return 0xe2e8f0;
    if (slot === 'tail_fin' || slot === 'wing_flap' || slot === 'wing_tip' || slot === 'rotor_hub') return 0xf59e0b;
    if (slot === 'canopy_frame' || slot === 'cargo_ramp' || slot === 'pylon_pod') return 0xe11d48;
    if (slot === 'spine_dorsal' || slot === 'nacelle' || slot === 'tail_boom') return 0x0369a1;
    return 0x0ea5e9;
  }

  // factory-gloss multi-tone aerospace livery
  if (slot === 'chassis' || slot === 'undertray' || slot === 'radome_tip') return 0x171c26;
  if (slot === 'skid_strut' || slot === 'nozzle_bell' || slot === 'nozzle_collar' || slot === 'rotor_cuff') return 0x334155;
  if (slot === 'rotor_blade' || slot === 'intake_lip' || slot === 'fuselage_fore') return 0xe2e8f0;
  if (slot === 'tail_fin' || slot === 'canopy_frame' || slot === 'wing_tip' || slot === 'rotor_hub') return 0xf59e0b;
  if (slot === 'wing_flap' || slot === 'engine') return 0xdc2626;
  if (slot === 'spine_dorsal' || slot === 'nacelle' || slot === 'fuselage_aft') return 0x1d4ed8;
  return 0x2563eb;
}

export const PAINT_ROLE_OPTIONS: { role: VehicleSemanticRole; label: string; colorHex: string }[] = [
  { role: 'chassis', label: 'Fuselage / Airframe', colorHex: '#3f3f46' },
  { role: 'propeller', label: 'Propeller / Rotor (Spins)', colorHex: '#f59e0b' },
  { role: 'booster', label: 'Booster / Nozzle (Static)', colorHex: '#f97316' },
  { role: 'wheel', label: 'Landing Gear Wheel', colorHex: '#14b8a6' },
  { role: 'canopy', label: 'Cockpit Canopy (Revolute)', colorHex: '#38bdf8' },
  { role: 'door_fl', label: 'Cockpit Door L (Revolute)', colorHex: '#d1322c' },
  { role: 'door_fr', label: 'Cockpit Door R (Revolute)', colorHex: '#ef4444' },
  { role: 'cargo_ramp', label: 'Cargo Bay Ramp (Revolute)', colorHex: '#c93b98' },
  { role: 'flap_l', label: 'Control Flap L (Revolute)', colorHex: '#ea580c' },
  { role: 'flap_r', label: 'Control Flap R (Revolute)', colorHex: '#fb923c' },
  { role: 'glass', label: 'Canopy Glass', colorHex: '#7dd3fc' },
  { role: 'seat', label: 'Pilot Seat (+IK)', colorHex: '#6b7280' },
  { role: 'steering_wheel', label: 'Flight Yoke / Stick (+IK)', colorHex: '#a16207' },
  { role: 'bumper', label: 'Breakaway Wingtip / Boom', colorHex: '#e25aa8' },
  { role: 'static_part', label: 'Static Airframe Panel', colorHex: '#2d8a4e' },
];
