import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { KhrParsedAsset, KhrParsedBody, KhrParsedJoint } from "@khr3/r3f";
import type { KhrAssetBundle, KhrBodySpec, KhrJointDriveSpec, KhrJointSpec } from "../cad/khr/types.ts";

const parsedByBundle = new WeakMap<KhrAssetBundle, KhrParsedAsset>();

export function parsedAssetOf(bundle: KhrAssetBundle): KhrParsedAsset | undefined {
    return parsedByBundle.get(bundle);
}

function jointKind(link: KhrParsedJoint): KhrJointSpec["kind"] {
    if (link.spherical) return "spherical";
    if (link.axis === undefined) return "fixed";
    return link.axis < 3 ? "prismatic" : "revolute";
}

function jointSpec(link: KhrParsedJoint, index: number): KhrJointSpec {
    const axis: [number, number, number] = [0, 0, 0];
    if (link.axis !== undefined) axis[((link.axis % 3) + 3) % 3] = 1;
    const drives: KhrJointDriveSpec[] = link.drives.map((drive) => ({
        type: drive.type,
        mode: drive.mode,
        axis: (drive.axis % 3) as 0 | 1 | 2,
        positionTarget: drive.positionTarget,
        velocityTarget: drive.velocityTarget,
        stiffness: drive.stiffness,
        damping: drive.damping,
        maxForce: drive.maxForce,
    }));
    return {
        index,
        nodeName: link.first.object.name,
        connectedNodeName: link.second.object.name,
        kind: jointKind(link),
        axis,
        limits: link.bounds ? [link.bounds[0], link.bounds[1]] : null,
        enableCollision: link.contacts,
        drives,
        anchor1: [link.a.position.x, link.a.position.y, link.a.position.z],
        anchor2: [link.b.position.x, link.b.position.y, link.b.position.z],
    };
}

function indexNames(root: THREE.Object3D): Map<string, THREE.Object3D> {
    const byName = new Map<string, THREE.Object3D>();
    root.traverse((object) => {
        if (object.name && !byName.has(object.name)) byName.set(object.name, object);
    });
    return byName;
}

/**
 * Visual clone plus joint metadata taken from `@khr3/r3f` `readScene`.
 * Physics mounting uses the parsed asset directly. This bundle is the visual/socket view.
 */
export function bundleFromParsed(gltf: GLTF, parsed: KhrParsedAsset): KhrAssetBundle {
    const cloned = cloneSkinned(gltf.scene);
    const scene = cloned instanceof THREE.Group ? cloned : new THREE.Group().add(cloned);
    const group = scene instanceof THREE.Group ? scene : new THREE.Group();
    if (group !== scene) group.add(scene);
    const names = indexNames(group);
    const jointByChild = new Map<KhrParsedBody, KhrParsedJoint>();
    for (const link of parsed.joints) jointByChild.set(link.first, link);
    const bodies: KhrBodySpec[] = [];
    for (const body of parsed.bodies) {
        if (!body.motion && body.colliders.length === 0) continue;
        const object = names.get(body.object.name);
        if (!object) continue;
        const link = jointByChild.get(body);
        bodies.push({
            nodeName: object.name,
            isKinematic: body.motion?.isKinematic === true,
            hasExplicitMotion: Boolean(body.motion),
            mass: body.motion?.mass,
            centerOfMass: body.motion?.centerOfMass,
            inertiaDiagonal: body.motion?.inertiaDiagonal,
            inertiaOrientation: body.motion?.inertiaOrientation,
            linearVelocity: body.motion?.linearVelocity,
            angularVelocity: body.motion?.angularVelocity,
            gravityFactor: body.motion?.gravityFactor,
            localPosition: [body.position.x, body.position.y, body.position.z],
            localQuaternion: [body.rotation.x, body.rotation.y, body.rotation.z, body.rotation.w],
            colliders: [],
            joint: link ? jointSpec(link, bodies.length) : null,
            object,
        });
    }
    const bundle: KhrAssetBundle = { scene: group, bodies };
    parsedByBundle.set(bundle, parsed);
    return bundle;
}
