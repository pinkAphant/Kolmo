import * as THREE from 'three';
import {
  cloneDefaultNodePhysicsTag,
  type NodePhysicsTag,
} from './houseSchema.ts';
import {
  HouseExportValidationError,
  type ExpectedJointManifest,
  type HouseExportExpectation,
} from './houseValidation.ts';

export interface ImportedAuthoringManifest {
  readonly meshes: readonly THREE.Mesh[];
  readonly effectiveTags: Readonly<Record<string, NodePhysicsTag>>;
  readonly expectation: HouseExportExpectation;
}

function fail(reasons: readonly string[]): never {
  throw new HouseExportValidationError(reasons);
}

function validateNodeTagMap(
  meshNames: readonly string[],
  nodeTags: Readonly<Record<string, NodePhysicsTag>>,
): {
  readonly effectiveTags: Record<string, NodePhysicsTag>;
  readonly expectation: HouseExportExpectation;
} {
  if (meshNames.length === 0) fail(['Imported asset must contain at least one mesh.']);

  const names = new Set<string>();
  for (const name of meshNames) {
    if (!name || names.has(name)) fail([`Imported mesh name "${name}" must be unique and nonempty.`]);
    names.add(name);
  }
  for (const key of Object.keys(nodeTags)) {
    if (!names.has(key)) fail([`Physics tag references unknown imported mesh "${key}".`]);
  }

  const effectiveTags: Record<string, NodePhysicsTag> = {};
  const reasons: string[] = [];
  for (const meshName of meshNames) {
    const rawTag = nodeTags[meshName];
    const tag = rawTag ? cloneDefaultNodePhysicsTag(rawTag) : cloneDefaultNodePhysicsTag();
    effectiveTags[meshName] = tag;
    if (typeof tag.enabled !== 'boolean') reasons.push(`Node "${meshName}" enabled flag must be boolean.`);
    if (tag.bodyMode !== 'static' && tag.bodyMode !== 'dynamic') reasons.push(`Node "${meshName}" has invalid body mode.`);
    if (!['box', 'sphere', 'cylinder', 'capsule', 'convexHull', 'trimesh'].includes(tag.colliderKind)) {
      reasons.push(`Node "${meshName}" has invalid collider kind.`);
    }
    if (!tag.enabled) continue;
    if (tag.bodyMode === 'dynamic') {
      if (!Number.isFinite(tag.mass) || tag.mass <= 0) reasons.push(`Dynamic node "${meshName}" requires positive finite mass.`);
      if (tag.colliderKind === 'trimesh') reasons.push(`Dynamic node "${meshName}" cannot use a trimesh collider.`);
    }
    if (tag.jointKind === 'none') continue;
    if (!['revolute', 'prismatic', 'fixed'].includes(tag.jointKind)) {
      reasons.push(`Node "${meshName}" has invalid joint kind.`);
      continue;
    }
    if (tag.connectedNodeName === meshName) reasons.push(`Joint "${meshName}" cannot connect to itself.`);
    if (tag.jointKind === 'fixed' && tag.driveMode !== 'none') {
      reasons.push(`Fixed joint "${meshName}" cannot have a drive.`);
    }
    if (tag.jointKind !== 'fixed') {
      if (!Array.isArray(tag.axis) || tag.axis.length !== 3 || !tag.axis.every(Number.isFinite) || Math.hypot(...tag.axis) <= 1e-8) {
        reasons.push(`Joint "${meshName}" requires a finite non-zero axis.`);
      }
      const limitsValid =
        Array.isArray(tag.limits) &&
        tag.limits.length === 2 &&
        tag.limits.every(Number.isFinite);
      if (tag.hasLimits) {
        if (!limitsValid || tag.limits[0] > tag.limits[1]) {
          reasons.push(`Joint "${meshName}" has invalid limits.`);
        }
      }
      if (!['none', 'position', 'velocity'].includes(tag.driveMode)) {
        reasons.push(`Joint "${meshName}" has invalid drive mode.`);
      }
      if (tag.driveMode === 'position') {
        if (!Number.isFinite(tag.positionTarget)) reasons.push(`Joint "${meshName}" requires a finite position target.`);
        if (!Number.isFinite(tag.stiffness) || tag.stiffness < 0) reasons.push(`Joint "${meshName}" requires non-negative finite stiffness.`);
        if (
          tag.hasLimits &&
          limitsValid &&
          tag.limits[0] <= tag.limits[1] &&
          Number.isFinite(tag.positionTarget) &&
          (tag.positionTarget < tag.limits[0] || tag.positionTarget > tag.limits[1])
        ) {
          reasons.push(`Joint "${meshName}" position target lies outside its limits.`);
        }
      }
      if (tag.driveMode === 'velocity' && !Number.isFinite(tag.velocityTarget)) {
        reasons.push(`Joint "${meshName}" requires a finite velocity target.`);
      }
      if (tag.driveMode !== 'none') {
        if (!Number.isFinite(tag.damping) || tag.damping < 0) reasons.push(`Joint "${meshName}" requires non-negative finite damping.`);
        if (tag.maxForce !== undefined && (!Number.isFinite(tag.maxForce) || tag.maxForce < 0)) {
          reasons.push(`Joint "${meshName}" requires non-negative finite maxForce.`);
        }
      }
    }
  }
  if (reasons.length > 0) fail(reasons);

  const parentByName = new Map<string, string>();
  const expectedJoints: ExpectedJointManifest[] = [];
  let staticColliderCount = 0;
  for (const meshName of meshNames) {
    const tag = effectiveTags[meshName]!;
    if (!tag.enabled) continue;
    if (tag.bodyMode === 'static') {
      if (tag.jointKind !== 'none' || tag.driveMode !== 'none') {
        fail([`Static node "${meshName}" cannot carry joint or drive physics; make it dynamic or remove that configuration.`]);
      }
      staticColliderCount++;
      continue;
    }
    if (tag.jointKind === 'none') continue;
    const connected = tag.connectedNodeName;
    let resolvedParent = 'Structure_Static';
    if (connected !== 'Structure_Static') {
      const parentTag = effectiveTags[connected];
      if (!parentTag) fail([`Joint parent "${connected}" on "${meshName}" is missing or unknown.`]);
      if (!parentTag.enabled) fail([`Joint parent "${connected}" on "${meshName}" is disabled.`]);
      if (parentTag.bodyMode === 'dynamic') {
        parentByName.set(meshName, connected);
        resolvedParent = connected;
      }
    }
    expectedJoints.push({
      nodeName: meshName,
      connectedNodeName: resolvedParent,
      kind: tag.jointKind,
      limits: tag.jointKind !== 'fixed' && tag.hasLimits ? [...tag.limits] : null,
    });
  }

  for (const name of parentByName.keys()) {
    const visited = new Set([name]);
    let current = parentByName.get(name);
    while (current) {
      if (visited.has(current)) fail([`Dynamic joint graph contains a cycle involving "${name}".`]);
      visited.add(current);
      current = parentByName.get(current);
    }
  }
  if (staticColliderCount === 0) {
    fail(['Imported asset requires at least one enabled static collider; no anchor was fabricated.']);
  }

  return {
    effectiveTags,
    expectation: {
      visualNodes: [...meshNames],
      bodies: [
        { nodeName: 'Structure_Static', isKinematic: true, colliderCount: staticColliderCount },
        ...meshNames
          .filter((meshName) => {
            const tag = effectiveTags[meshName]!;
            return tag.enabled && tag.bodyMode === 'dynamic';
          })
          .map((meshName) => ({ nodeName: meshName, isKinematic: false, colliderCount: 1 })),
      ],
      joints: expectedJoints,
      minimumStaticColliders: 1,
    },
  };
}

export function validateImportedAuthoring(
  normalizedScene: THREE.Group,
  nodeTags: Readonly<Record<string, NodePhysicsTag>>,
): ImportedAuthoringManifest {
  const meshes = normalizedScene.children.filter(
    (child): child is THREE.Mesh => child instanceof THREE.Mesh,
  );
  const { effectiveTags, expectation } = validateNodeTagMap(
    meshes.map((mesh) => mesh.name),
    nodeTags,
  );
  return { meshes, effectiveTags, expectation };
}

export function parseEmbeddedNodeTags(raw: unknown): Record<string, NodePhysicsTag> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HouseExportValidationError(['khrHouseNodeTags metadata must be an object.']);
  }
  const tags: Record<string, NodePhysicsTag> = {};
  const meshNames: string[] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (!name || !value || typeof value !== 'object' || Array.isArray(value)) {
      throw new HouseExportValidationError([`khrHouseNodeTags entry "${name}" must be an object.`]);
    }
    tags[name] = cloneDefaultNodePhysicsTag(value as Partial<NodePhysicsTag>);
    meshNames.push(name);
  }
  return validateNodeTagMap(meshNames, tags).effectiveTags;
}

/**
 * Heuristically infers a default `NodePhysicsTag` for an imported mesh node name
 * (hinged door/gate, prismatic sash/bay window, velocity rotor/fan, or free vane/pendulum).
 */
export function inferDefaultNodeTag(meshName: string): NodePhysicsTag {
  const lower = meshName.toLowerCase();
  if (/door|gate|shutter|cabdoor/.test(lower)) {
    return cloneDefaultNodePhysicsTag({
      bodyMode: 'dynamic',
      mass: 24,
      jointKind: 'revolute',
      axis: [0, 1, 0],
      hasLimits: true,
      limits: [0, Number((Math.PI / 2).toFixed(4))],
      driveMode: 'position',
      positionTarget: 0,
      stiffness: 160,
      damping: 18,
      role: 'door',
    });
  }
  if (/window|sash|bay|garage/.test(lower)) {
    return cloneDefaultNodePhysicsTag({
      bodyMode: 'dynamic',
      mass: 10,
      jointKind: 'prismatic',
      axis: [0, 1, 0],
      hasLimits: true,
      limits: [0, 0.85],
      driveMode: 'position',
      positionTarget: 0,
      stiffness: 200,
      damping: 22,
      role: 'window',
    });
  }
  if (/rotor|blade|mill|fan|wheel/.test(lower)) {
    return cloneDefaultNodePhysicsTag({
      bodyMode: 'dynamic',
      mass: 14,
      jointKind: 'revolute',
      axis: [0, 0, 1],
      hasLimits: false,
      driveMode: 'velocity',
      velocityTarget: 2.2,
      stiffness: 0,
      damping: 12,
      role: 'rotor',
    });
  }
  if (/vane|swing|chime|pendulum/.test(lower)) {
    const isYaw = /vane/.test(lower);
    return cloneDefaultNodePhysicsTag({
      bodyMode: 'dynamic',
      mass: 4,
      jointKind: 'revolute',
      axis: isYaw ? [0, 1, 0] : [1, 0, 0],
      hasLimits: !isYaw,
      limits: [-0.85, 0.85],
      driveMode: 'none',
      stiffness: 0,
      damping: 0.6,
      role: isYaw ? 'vane' : 'pendulum',
    });
  }
  return cloneDefaultNodePhysicsTag();
}
