import * as THREE from 'three';
import type { KhrDroneConfig, KhrFlightConfig } from '@khr3/core';
import {
  ARCHETYPE_SPECS,
  type ChassisColliderBox,
  type EcctrlPropellerMeta,
  type EcctrlWheelMeta,
  type KhrJointSpec,
  type MassSummary,
  type PartOffsetMap,
  type VehicleArchetypeId,
  type VehicleLoadout,
} from './vehicleSpecs.ts';
import { computeCompositeMass, disposeObjectTree, type PartMassItem } from './massInertia.ts';
import { buildWheelPuckGroup } from './wheelMaker.ts';
import { qMm } from './cadLoft.ts';
import { applyRgb555ShaderToScene, createCraftMaterials } from './cad/cadMaterials.ts';
import { beginHullAudit, endHullAudit, type IndexedCraftHull } from './cad/cadHull.ts';
import type { VehicleBuildContext } from './cad/buildContext.ts';
import { buildHelicopterArchetype } from './archetypes/buildHelicopter.ts';
import { buildQuadDroneArchetype } from './archetypes/buildQuadDrone.ts';
import { buildPropPlaneArchetype } from './archetypes/buildPropPlane.ts';
import { buildSupersonicJetArchetype } from './archetypes/buildSupersonicJet.ts';
import { buildStarfighterArchetype } from './archetypes/buildStarfighter.ts';
import { buildJetpackArchetype } from './archetypes/buildJetpack.ts';

export interface VacantSocketPreview {
  name: string;
  position: [number, number, number];
  size: [number, number, number];
}

export interface BuiltVehicleRig {
  archetype?: VehicleArchetypeId;
  root: THREE.Group;
  chassisGroup: THREE.Group;
  partsByName: Map<string, THREE.Object3D>;
  joints: KhrJointSpec[];
  wheels: EcctrlWheelMeta[];
  thrusters: EcctrlPropellerMeta[];
  mass: MassSummary;
  engineHp: number;
  chassisBoxSize: [number, number, number];
  chassisBoxCenter: [number, number, number];
  chassisColliders: ChassisColliderBox[];
  aeroCenter?: [number, number, number];
  droneTune?: Partial<KhrDroneConfig>;
  flightTune?: Partial<KhrFlightConfig>;
  ikDots: { name: string; position: [number, number, number]; color: number }[];
  vacantSockets?: VacantSocketPreview[];
  hulls?: readonly IndexedCraftHull[];
  dispose: () => void;
}

export function buildProceduralVehicle(
  loadout: VehicleLoadout,
  offsets: PartOffsetMap = {}
): BuiltVehicleRig {
  const spec = ARCHETYPE_SPECS[loadout.archetype] ?? ARCHETYPE_SPECS.helicopter;
  const flat = true;

  const root = new THREE.Group();
  root.name = `KHR_${spec.id.replace(/-/g, '_')}`;

  const chassisGroup = new THREE.Group();
  chassisGroup.name = 'Chassis';
  root.add(chassisGroup);

  const partsByName = new Map<string, THREE.Object3D>();
  const joints: KhrJointSpec[] = [];
  const wheels: EcctrlWheelMeta[] = [];
  const thrusters: EcctrlPropellerMeta[] = [];
  const chassisColliders: ChassisColliderBox[] = [];
  const ikDots: { name: string; position: [number, number, number]; color: number }[] = [];
  const vacantSockets: VacantSocketPreview[] = [];
  const massItems: PartMassItem[] = [];

  const mats = createCraftMaterials(loadout.finish);

  const registerPart = (
    obj: THREE.Object3D,
    massKg: number,
    center: [number, number, number],
    articulated = false
  ) => {
    const off = offsets[obj.name];
    if (off) {
      obj.position.set(
        qMm(obj.position.x + off[0]),
        qMm(obj.position.y + off[1]),
        qMm(obj.position.z + off[2])
      );
    }
    partsByName.set(obj.name, obj);
    massItems.push({ massKg, center, articulated });
  };

  const addSocket = (name: string, pos: [number, number, number], color: number) => {
    const s = new THREE.Object3D();
    s.name = name;
    s.position.set(qMm(pos[0]), qMm(pos[1]), qMm(pos[2]));
    chassisGroup.add(s);
    ikDots.push({ name, position: [qMm(pos[0]), qMm(pos[1]), qMm(pos[2])], color });
  };

  const addGearWheel = (
    name: string,
    wx: number,
    wy: number,
    wz: number,
    steer: boolean,
    drive: boolean,
    scaleR = 1.0
  ) => {
    if (!loadout.landingGear) return;
    const r = qMm(loadout.wheelPuck.radius * scaleR);
    const w = qMm(loadout.wheelPuck.width * scaleR);
    const side: 1 | -1 = wx >= 0 ? 1 : -1;
    const wg = buildWheelPuckGroup({ ...loadout.wheelPuck, radius: r, width: w }, side, name, flat);
    applyRgb555ShaderToScene(wg, loadout.finish === 'studio-flat');
    wg.position.set(qMm(wx), qMm(wy), qMm(wz));
    root.add(wg);
    partsByName.set(name, wg);
    const travel = qMm(loadout.suspensionTravelM);
    const isNose = steer && !drive;
    const driveMain = loadout.drivetrain === 'rwd' || loadout.drivetrain === 'awd';
    const driveNose = loadout.drivetrain === 'fwd' || loadout.drivetrain === 'awd';
    const driveWheel = isNose ? driveNose : driveMain;
    wheels.push({
      name,
      position: [qMm(wx), qMm(wy), qMm(wz)],
      radius: r,
      width: w,
      travel,
      sag: qMm(Math.min(travel * 0.35, 0.1)),
      steer,
      drive: driveWheel,
      brake: true,
      driveTorqueWeight: driveWheel ? 1 : 0,
      tireGripFactor: 1.45,
    });
  };

  const addThrusterNode = (meta: EcctrlPropellerMeta, node: THREE.Object3D) => {
    node.position.set(qMm(meta.position[0]), qMm(meta.position[1]), qMm(meta.position[2]));
    node.rotation.set(meta.rotation[0], meta.rotation[1], meta.rotation[2]);
    const off = offsets[meta.name];
    if (off) {
      node.position.x = qMm(node.position.x + off[0]);
      node.position.y = qMm(node.position.y + off[1]);
      node.position.z = qMm(node.position.z + off[2]);
      meta.position = [node.position.x, node.position.y, node.position.z];
    }
    chassisGroup.add(node);
    partsByName.set(meta.name, node);
    thrusters.push(meta);
  };

  const ctx: VehicleBuildContext = {
    spec,
    loadout,
    mats,
    flat,
    fS: loadout.fuselageScale,
    wS: loadout.wingspanScale,
    liftY: loadout.rideHeightM,
    tScale: loadout.thrusterScale,
    boostMult: loadout.boostMultiplier,
    root,
    chassisGroup,
    joints,
    wheels,
    thrusters,
    chassisColliders,
    vacantSockets,
    registerPart,
    addSocket,
    addGearWheel,
    addThrusterNode,
  };

  beginHullAudit();
  let res;
  let builtHulls: IndexedCraftHull[] = [];
  try {
    res =
      spec.id === 'helicopter'
        ? buildHelicopterArchetype(ctx)
        : spec.id === 'quad-drone'
          ? buildQuadDroneArchetype(ctx)
          : spec.id === 'prop-plane'
            ? buildPropPlaneArchetype(ctx)
            : spec.id === 'supersonic-jet'
              ? buildSupersonicJetArchetype(ctx)
              : spec.id === 'starfighter'
                ? buildStarfighterArchetype(ctx)
                : buildJetpackArchetype(ctx);
  } finally {
    builtHulls = endHullAudit();
  }

  const mass = computeCompositeMass(
    massItems.length > 0 ? massItems : [{ massKg: spec.baseMassKg, center: res.chassisBoxCenter }]
  );

  const findSocketPos = (...names: string[]): [number, number, number] | null => {
    for (const n of names) {
      const hit = ikDots.find((d) => d.name === n);
      if (hit) return hit.position;
    }
    return null;
  };
  const canonicalSeatPos: [number, number, number] =
    findSocketPos('Socket_DriverSeat', 'Socket_Seat', 'IK_Hips_Pilot') ?? [
      0,
      qMm(mass.centerOfMass[1] + 0.15),
      0,
    ];
  const canonicalExitPos: [number, number, number] =
    findSocketPos('Socket_DriverExit', 'Socket_Exit') ?? [
      qMm(canonicalSeatPos[0] + 1.35),
      qMm(Math.max(0.25, canonicalSeatPos[1] - 0.15)),
      canonicalSeatPos[2],
    ];
  if (!findSocketPos('Socket_DriverSeat')) {
    addSocket('Socket_DriverSeat', canonicalSeatPos, 0xe879f9);
  }
  if (!findSocketPos('Socket_DriverExit')) {
    addSocket('Socket_DriverExit', canonicalExitPos, 0x4ade80);
  }

  return {
    archetype: spec.id,
    root,
    chassisGroup,
    partsByName,
    joints,
    wheels,
    thrusters,
    mass,
    engineHp: spec.engineHp,
    chassisBoxSize: res.chassisBoxSize,
    chassisBoxCenter: res.chassisBoxCenter,
    chassisColliders,
    ...(res.aeroCenter ? { aeroCenter: res.aeroCenter } : {}),
    ...(res.droneTune ? { droneTune: res.droneTune } : {}),
    ...(res.flightTune ? { flightTune: res.flightTune } : {}),
    ikDots,
    vacantSockets,
    hulls: builtHulls,
    dispose: () => {
      disposeObjectTree(root, { disposeTextures: false });
    },
  };
}
