import { implicitCollider, primitiveCollider } from "@khr3/cad";
import type { KhrExportNodeSpec } from "@khr3/core";
import { Object3D, type Mesh } from "three";

export function meshCollider(
    mesh: Mesh,
    material: { friction: number; restitution: number },
): KhrExportNodeSpec {
    const positions = mesh.geometry.getAttribute("position");
    const vertices = new Float32Array(positions.count * 3);
    for (let i = 0; i < positions.count; i++) {
        const offset = i * 3;
        vertices[offset] = positions.getX(i);
        vertices[offset + 1] = positions.getY(i);
        vertices[offset + 2] = positions.getZ(i);
    }

    const collider = primitiveCollider(mesh, mesh) ?? implicitCollider({
        shape: { type: "convexHull", vertices, meshNodeName: mesh.name },
        localPosition: [0, 0, 0],
        localQuaternion: [0, 0, 0, 1],
    });
    const { shape, localPosition, localQuaternion } = collider;
    if (shape.type !== "box" && shape.type !== "sphere" && shape.type !== "cylinder" && shape.type !== "capsule") {
        return { node: mesh, collider: { meshNode: mesh, convexHull: true, ...material } };
    }

    const node = new Object3D();
    node.name = mesh.name + "_Collider";
    if (localPosition) node.position.fromArray(localPosition);
    if (localQuaternion) node.quaternion.fromArray(localQuaternion);
    mesh.add(node);
    return { node, collider: { shape, ...material } };
}
