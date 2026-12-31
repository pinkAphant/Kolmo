import { Group, Mesh, Quaternion, Vector3 } from "three";
import { computeRelativePose, extractMeshColliderShape, type KhrColliderSpec } from "@khr3/core/bundle";
import { decodeMotion } from "@khr3/core/glb";
import { implicitCollider, primitiveCollider } from "@khr3/cad";
import { collectCanonicalSockets } from "./cad/export.ts";
import { computeAssemblyMassAndCom, wheelMassKg, DEFAULT_SI_WHEEL_DENSITY } from "@khr3/cad/mechanics";
import { type KolmoAssetBundle, type KolmoBodySpec } from "./cad/bundle.ts";
import { exportKhrBundleToGlb, disposeRigBundle } from "./cars/index.ts";
import { buildWorkshop, type WorkshopDocument } from "./workstation.ts";

/** Static subassemblies contribute to chassis mass while mounted. Only detached copies
 * receive a separate rigid body. Preserve their original construction poses. */
function detachedBody(bundle: KolmoAssetBundle, id: string): KolmoBodySpec {
    const object = bundle.scene.getObjectByName(id);
    if (!object) throw new RangeError("Unknown component " + id);
    const wheel = bundle.wheels.find(w => w.object === object);
    const colliders: KhrColliderSpec[] = [];
    let mass = object.userData.cadPartMassKg;
    if (wheel) {
        const {radius, width, wheelDensity = DEFAULT_SI_WHEEL_DENSITY} = wheel;
        mass = wheelMassKg(wheel);
        colliders.push({
            shape:{type:"cylinder", radiusTop:radius, radiusBottom:radius, height:width},
            localPosition:[0,0,0], localQuaternion:[0,0,Math.SQRT1_2,Math.SQRT1_2], density:wheelDensity
        });
        // A loose wheel is a rolling rigid body. Never mount a second suspension.
        const {object: _, ...settings} = wheel;
        object.userData.wheelSettings = settings;
        delete object.userData.ecctrl;
    } else {
        object.traverse(node => {
            if (!(node instanceof Mesh)) return;
            colliders.push(primitiveCollider(node,object) ?? implicitCollider({
                ...computeRelativePose(object,node), shape:extractMeshColliderShape(node,node.name,true)
            }));
        });
    }
    if (!Number.isFinite(mass) || mass <= 0 || !colliders.length) throw new RangeError("Not a solid component " + id);
    return {object, nodeName:id, role:wheel ? "wheel" : id, joint:null, colliders,
        ...decodeMotion({mass},true,id), localPosition:[0,0,0],localQuaternion:[0,0,0,1]};
}

/** Export a severed assembly in its pivot frame, retaining internal joints and sockets.
 * Use an isolated build so no live selection, preview pose or parent can leak into the GLB. */
export async function exportWorkshopComponent(doc: WorkshopDocument, id: string) {
    if (!doc.key.startsWith("chassis/")) throw new RangeError("Expected an automotive recipe");
    const {bundle} = buildWorkshop(doc);
    try {
        const root = bundle.bodies.find(b => b.nodeName === id) ?? detachedBody(bundle,id);
        if (root.role === "chassis") throw new RangeError("Use the assembly export for the chassis");
        const scene = new Group();
        scene.name = "Component_" + id;
        const obj = root.object;
        const parent = obj.parent!;
        obj.userData.sourceMount = {key:doc.key, parent:parent.name, position:obj.position.toArray(),
            quaternion:obj.quaternion.toArray(), joint:root.joint};
        scene.add(obj);
        try {
            obj.position.setScalar(0);
            obj.quaternion.identity();
            scene.updateMatrixWorld(true);
            const bodies: KolmoBodySpec[] = [{...root, joint:null, breakaway:undefined,
                localPosition:[0,0,0],localQuaternion:[0,0,0,1]}];
            for (const b of bundle.bodies) {
                if (b === root || scene.getObjectByName(b.nodeName) !== b.object) continue;
                if (!b.joint || !scene.getObjectByName(b.joint.connectedNodeName))
                    throw new Error("Component has external joint " + b.nodeName);
                bodies.push({...b,localPosition:b.object.getWorldPosition(new Vector3()).toArray(),
                    localQuaternion:b.object.getWorldQuaternion(new Quaternion()).toArray()});
            }
            const poses = collectCanonicalSockets(scene,id,new Set(bodies.map(b => b.object)));
            for (const [name,pose] of Object.entries(poses.socketPoses)) {
                const node = scene.getObjectByName(name);
                if (node) node.userData.ikSocketPose = {...node.userData.ikSocketPose,...pose};
            }
            return await exportKhrBundleToGlb({scene,bodies,...poses,wheels:[],propellers:[],
                collisionFilters:bundle.collisionFilters, ...computeAssemblyMassAndCom(bodies)});
        } finally {
            parent.add(obj);
        }
    } finally {
        disposeRigBundle(bundle);
    }
}
