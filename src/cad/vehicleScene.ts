import { compileKhrScene, type KhrExportNodeFields, type KhrExportNodeSpec, type KhrJointLimit } from "@khr3/core";
import { meshColliderOptions, type KhrJointSpec } from "@khr3/core/bundle";
import type { KhrParsedAsset } from "@khr3/r3f";
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, Object3D, Quaternion } from "three";
import type { KolmoAssetBundle } from "./bundle.ts";
import { vehicleAssemblyOptions } from "./vehicleExport.ts";

const collisionMaterial = new MeshBasicMaterial({ visible: false });

/** The npm scene compiler consumes node specs. Keep targets by object identity,
 * including closure links which don't appear in the visual parent tree. */
export function compileVehicleScene(bundle: KolmoAssetBundle): KhrParsedAsset {
    const options = vehicleAssemblyOptions(bundle);
    const nodes: KhrExportNodeSpec[] = [...options.nodes ?? []];
    const temporary: Object3D[] = [];
    const bodies = new Map(bundle.bodies.map(body => [body.nodeName, body.object]));
    const links = new Set<KhrJointSpec>();
    const attachments = new Set<string>();
    function attach(parent: Object3D, node: Object3D) {
        temporary.push(node);
        parent.add(node);
        return node;
    }
    function joint(link: KhrJointSpec, child: Object3D): KhrExportNodeFields["joint"] {
        const parent = bodies.get(link.connectedNodeName);
        if (!parent) throw Error("Unknown joint parent " + link.connectedNodeName);
        links.add(link);
        if (link.attachmentNodeNames) attachments.add(link.attachmentNodeNames[0]);
        const { kind, axis, enableCollision, limitDamping, limitStiffness } = link;
        return {
            connectedNode: parent, kind, axis, enableCollision, limitDamping, limitStiffness,
            connectedFrame: { translation: link.anchor1, rotation: link.frame1 ??
                parent.getWorldQuaternion(new Quaternion()).invert().multiply(child.getWorldQuaternion(new Quaternion())).toArray() },
            frame: { translation: link.anchor2, rotation: link.frame2 },
            limits: kind === "generic" ? (link.definition?.limits ?? []) as KhrJointLimit[] : link.limits,
            drives: kind === "fixed" ? [] : link.drive && link.drives.length <= 1 ? [link.drive] : link.drives,
        };
    }
    try {
        for (const body of bundle.bodies) {
            const { object, mass, centerOfMass, inertiaDiagonal, inertiaOrientation, gravityFactor,
                isKinematic, linearVelocity, angularVelocity } = body;
            nodes.push({
                node: object, extras: options.bodyExtras?.(body),
                motion: body.hasExplicitMotion === false ? undefined : { mass, centerOfMass, inertiaDiagonal,
                    inertiaOrientation, gravityFactor, isKinematic, linearVelocity, angularVelocity },
                joint: body.joint ? joint(body.joint, object) : undefined,
            });
            for (const [i, col] of body.colliders.entries()) {
                const { shape, density, collisionFilter, localPosition, localQuaternion, collisionGroups, ...material } = col;
                // Use the physical buffers even if a higher-detail visual shares the collider name.
                let node: Object3D;
                let geometry: KhrExportNodeFields["collider"];
                if ("vertices" in shape) {
                    const buffer = new BufferGeometry().setAttribute("position", new BufferAttribute(shape.vertices, 3));
                    if ("indices" in shape) buffer.setIndex(new BufferAttribute(shape.indices, 1));
                    node = new Mesh(buffer, collisionMaterial);
                    node.userData.kolmoColliderOnly = true;
                    geometry = { meshNode: node, ...meshColliderOptions(shape) };
                } else {
                    node = new Object3D();
                    geometry = { shape };
                }
                node.name = body.nodeName + "_Col_" + i;
                node.position.fromArray(localPosition);
                node.quaternion.fromArray(localQuaternion);
                const filter = collisionFilter == null ? undefined : bundle.collisionFilters?.[collisionFilter];
                nodes.push({ node: attach(object, node), collider: { ...geometry, ...material, ...filter },
                    extras: density == null ? undefined : { cadDensityKgM3: density } });
            }
        }
        for (const link of bundle.joints ?? []) {
            if (links.has(link) || (link.attachmentNodeNames && attachments.has(link.attachmentNodeNames[0]))) continue;
            const child = bodies.get(link.nodeName);
            if (!child) throw Error("Unknown joint body " + link.nodeName);
            const node = attach(child, new Object3D());
            node.name = link.nodeName + "_Link_" + link.index;
            nodes.push({ node, joint: joint(link, child) });
        }
        for (const { object, nodeName, shape, collisionFilter } of bundle.triggers ?? []) {
            const filter = collisionFilter == null ? undefined : bundle.collisionFilters?.[collisionFilter];
            const spec = nodes.find(n => n.node === object || n.nodeName === nodeName);
            const trigger = spec?.trigger ?? ("vertices" in shape
                ? { meshNodeName: shape.meshNodeName, ...meshColliderOptions(shape) } : { shape });
            if (spec) spec.trigger = { ...filter, ...trigger };
            else nodes.push({ node: object, trigger: { ...filter, ...trigger } });
        }
        return compileKhrScene(bundle.scene, nodes, options.sceneExtras);
    } finally {
        for (const node of temporary) node.removeFromParent();
    }
}
