import { diagonalizeInertiaTensor, sumLauncherBoxes, type MassBoxLike } from "./inertia.js";
import {
  boxInertiaDiagonal,
  buildLauncherParts,
  fallbackRailSocket,
  resolveLauncherSockets,
  type LauncherPart,
  type LauncherRecipe,
  type Quat,
  type ResolvedLauncherSockets,
  type Vec3,
} from "./launcherParts.js";
import { RAIL_SOCKETS, type LauncherSpec, type RailSocketName } from "./schema.js";

export { diagonalizeInertiaTensor, sumLauncherBoxes };

export interface LauncherNode {
  readonly name: string;
  readonly parent: string;
  readonly position: Vec3;
  readonly size: Vec3;
}

export interface KhrLauncherNodeSpecLike {
  readonly nodeName: string;
  readonly motion?: {
    readonly isKinematic?: boolean;
    readonly mass?: number;
    readonly centerOfMass?: Vec3;
    readonly inertiaDiagonal?: Vec3;
    readonly inertiaOrientation?: Quat;
  };
  readonly collider?: {
    readonly shape: { readonly type: "box"; readonly size: Vec3 };
    readonly friction?: number;
  };
  readonly joint?: {
    readonly connectedNodeName: string;
    readonly kind: "revolute" | "prismatic";
    readonly axis: Vec3;
    readonly limits: [number, number];
    readonly drive: {
      readonly mode: "acceleration";
      readonly stiffness: number;
      readonly damping: number;
      readonly positionTarget: number;
    };
  };
  readonly extras?: Record<string, unknown>;
}

export interface LauncherPlan {
  readonly recipeId: string;
  readonly spec: LauncherSpec;
  readonly parts: LauncherPart[];
  readonly totalMassKg: number;
  readonly fixedMassKg: number;
  readonly centerOfMass: Vec3;
  readonly inertiaDiagonal: Vec3;
  readonly inertiaOrientation: Quat;
  readonly sockets: ResolvedLauncherSockets;
  readonly nodes: LauncherNode[];
  readonly specs: KhrLauncherNodeSpecLike[];
}

function buildAttachmentMassBoxes(recipe: LauncherRecipe, sockets: ResolvedLauncherSockets): MassBoxLike[] {
  const attachments = recipe.spec.attachments;
  if (!attachments) return [];
  const boxes: MassBoxLike[] = [];
  for (const rail of RAIL_SOCKETS) {
    const att = attachments[rail];
    if (att && att.massKg > 0) {
      const pos = sockets[rail] ?? fallbackRailSocket(recipe.dims, rail);
      boxes.push({
        massKg: att.massKg,
        center: [pos[0], pos[1], pos[2]],
        size: [0, 0, 0],
      });
    }
  }
  return boxes;
}

export function planLauncher(recipe: LauncherRecipe, friction = 0.5): LauncherPlan {
  if (!Number.isFinite(friction) || friction < 0) {
    throw new RangeError(`planLauncher(${recipe.id}): friction must be finite and >= 0`);
  }
  const parts = buildLauncherParts(recipe);
  const sockets = resolveLauncherSockets(recipe);
  const attachmentBoxes = buildAttachmentMassBoxes(recipe, sockets);
  const fixed = parts.filter((p) => !p.joint);
  const moving = parts.filter((p) => p.joint);
  const total = sumLauncherBoxes([...parts, ...attachmentBoxes]);
  const rootProps = sumLauncherBoxes([...fixed, ...attachmentBoxes]);
  const rootExtras: Record<string, unknown> = {
    role: "receiver",
    launcherId: recipe.id,
    ammoId: recipe.spec.ammoId,
    fireRateHz: recipe.spec.fireRateHz,
    magazineCapacity: recipe.spec.magazineCapacity,
  };
  if (recipe.spec.attachments && Object.keys(recipe.spec.attachments).length > 0) {
    rootExtras.attachments = recipe.spec.attachments;
  }

  const nodes: LauncherNode[] = [{ name: "Receiver_Root", parent: "root", position: [0, 0, 0], size: [0, 0, 0] }];
  const specs: KhrLauncherNodeSpecLike[] = [
    {
      nodeName: "Receiver_Root",
      motion: {
        isKinematic: false,
        mass: rootProps.massKg,
        centerOfMass: rootProps.centerOfMass,
        inertiaDiagonal: rootProps.inertiaDiagonal,
        inertiaOrientation: rootProps.inertiaOrientation,
      },
      extras: rootExtras,
    },
  ];

  for (const p of fixed) {
    nodes.push({ name: p.name, parent: "Receiver_Root", position: p.center, size: p.size });
    specs.push({
      nodeName: p.name,
      collider: { shape: { type: "box", size: p.size }, friction },
      extras: { role: p.role },
    });
  }

  for (const p of moving) {
    const j = p.joint!;
    const localOffset: Vec3 = [p.center[0] - j.anchor[0], p.center[1] - j.anchor[1], p.center[2] - j.anchor[2]];
    const ownDiag = boxInertiaDiagonal(p.massKg, p.size);
    nodes.push({ name: p.name, parent: "Receiver_Root", position: j.anchor, size: [0, 0, 0] });
    nodes.push({ name: `${p.name}_Collider`, parent: p.name, position: localOffset, size: p.size });
    specs.push({
      nodeName: `${p.name}_Collider`,
      collider: { shape: { type: "box", size: p.size }, friction },
    });
    specs.push({
      nodeName: p.name,
      motion: {
        isKinematic: false,
        mass: p.massKg,
        centerOfMass: localOffset,
        inertiaDiagonal: ownDiag,
        inertiaOrientation: [0, 0, 0, 1],
      },
      joint: {
        connectedNodeName: "Receiver_Root",
        kind: j.kind,
        axis: j.axis,
        limits: j.limits,
        drive: {
          mode: "acceleration",
          stiffness: j.stiffness,
          damping: j.damping,
          positionTarget: 0,
        },
      },
      extras: { role: p.role },
    });
  }

  for (const [sockName, pos] of Object.entries(sockets)) {
    if (!pos) continue;
    const nodeName = `Socket_${sockName}`;
    const att = (RAIL_SOCKETS as readonly string[]).includes(sockName)
      ? recipe.spec.attachments?.[sockName as RailSocketName]
      : undefined;
    nodes.push({
      name: nodeName,
      parent: "Receiver_Root",
      position: [pos[0], pos[1], pos[2]],
      size: [0, 0, 0],
    });
    specs.push({
      nodeName,
      extras: att
        ? { socketId: sockName, isIkAnchor: sockName.startsWith("grip_"), attachment: att }
        : { socketId: sockName, isIkAnchor: sockName.startsWith("grip_") },
    });
  }

  return {
    recipeId: recipe.id,
    spec: recipe.spec,
    parts,
    totalMassKg: total.massKg,
    fixedMassKg: rootProps.massKg,
    centerOfMass: total.centerOfMass,
    inertiaDiagonal: total.inertiaDiagonal,
    inertiaOrientation: total.inertiaOrientation,
    sockets,
    nodes,
    specs,
  };
}
