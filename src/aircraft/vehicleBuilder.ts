import { recipeMassKg } from "@khr3/cad/mass";
import * as THREE from 'three';
import type { DroneConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { FlightConfig } from '../cad/bundle.ts';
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
import { buildWheelPuckGroup } from '../cars/garage/wheelStyles.ts';
import { computeCompositeMass, type PartMassItem } from '@khr3/cad/mechanics';
import { disposeObjectTree } from '../cad/presentation.ts';
import { qMm } from '@khr3/cad/mesh';
import { applyRgb555ShaderToScene, createCraftMaterials, getAllocatedCraftMaterials } from './craftMaterials.ts';
import { beginHullAudit, endHullAudit, type IndexedCraftHull } from './craftHull.ts';
import type { VehicleBuildContext } from './buildContext.ts';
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
  constructionPoints?: import("../cad/bundle.ts").ConstructionPoints;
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
  droneTune?: Partial<DroneConfigType>;
  flightTune?: Partial<FlightConfig>;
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
    massItems.push({ name: obj.name, massKg, center, articulated });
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
    const r = Math.max(0.05, qMm(loadout.wheelPuck.radius * scaleR));
    const w = Math.max(0.04, qMm(loadout.wheelPuck.width * scaleR));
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
      steer,
      drive: driveWheel,
      brake: true,
      driveTorqueWeight: driveWheel ? 1 : 0,
      tireGripFactor: 1.45,
    });
  };

  const addThrusterNode = (meta: EcctrlPropellerMeta, node: THREE.Object3D, parent: THREE.Object3D = chassisGroup) => {
    const off = offsets[meta.name];
    const wx = qMm(meta.position[0] + (off ? off[0] : 0));
    const wy = qMm(meta.position[1] + (off ? off[1] : 0));
    const wz = qMm(meta.position[2] + (off ? off[2] : 0));
    meta.position = [wx, wy, wz];
    if (parent !== chassisGroup) {
      root.updateMatrixWorld(true);
      const localPos = new THREE.Vector3(wx, wy, wz);
      parent.worldToLocal(localPos);
      node.position.set(qMm(localPos.x), qMm(localPos.y), qMm(localPos.z));
    } else {
      node.position.set(wx, wy, wz);
    }
    node.rotation.set(meta.rotation[0], meta.rotation[1], meta.rotation[2]);
    parent.add(node);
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

  // Use the same loadout at the catalog dimensions as a density reference.
  // Run outside the hull audit so each build keeps its own source drawings.
  if (loadout.fuselageScale !== 1 || loadout.wingspanScale !== 1) {
    const reference = buildProceduralVehicle({ ...loadout, wingspanScale: 1, fuselageScale: 1 }, offsets);
    try {
      for (const item of massItems) {
        const name = item.name!;
        const original = reference.partsByName.get(name);
        if (!original) continue;
        item.massKg = recipeMassKg(item.massKg, original, partsByName.get(name)!);
        const joint = joints.find(j => j.nodeName === name);
        if (joint) joint.massKg = item.massKg;
      }
    } finally {
      reference.dispose();
    }
  }
  const mass = computeCompositeMass(
    massItems.length > 0 ? massItems : [{ massKg: spec.baseMassKg, center: res.chassisBoxCenter }]
  );

  const flightTune: Partial<FlightConfig> | undefined = res.flightTune
    ? {
        ...res.flightTune,
        ...(res.aeroCenter
          ? {
              aeroCenterOffset: [
                qMm(res.aeroCenter[0] - mass.centerOfMass[0]),
                qMm(res.aeroCenter[1] - mass.centerOfMass[1]),
                qMm(res.aeroCenter[2] - mass.centerOfMass[2]),
              ] as [number, number, number],
            }
          : {}),
      }
    : undefined;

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
    constructionPoints: {
      spanScale: { position: res.spanPoint, tangent: spec.id === 'starfighter'
        ? [2.42 * Math.cos(0.3), 2.42 * Math.sin(0.3), 0] : [res.spanPoint[0] / loadout.wingspanScale, 0, 0] },
      lengthScale: { position: res.nosePoint, tangent: [0, 0, res.nosePoint[2] / loadout.fuselageScale] },
    },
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
    ...(flightTune ? { flightTune } : {}),
    ikDots,
    vacantSockets,
    hulls: builtHulls,
    dispose: () => {
      const disposedOnTree = new Set<THREE.Material>();
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const ms = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of ms) if (m) disposedOnTree.add(m);
      });
      disposeObjectTree(root, { disposeTextures: false });
      for (const mat of getAllocatedCraftMaterials(mats)) {
        if (!disposedOnTree.has(mat)) mat.dispose();
      }
    },
  };
}
