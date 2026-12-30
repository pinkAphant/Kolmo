import { BufferGeometry, Euler, Quaternion, Float32BufferAttribute, InstancedMesh, Matrix4, Mesh, Object3D, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { WorkshopDocument } from "../../src/workstation.ts";

type Placement = NonNullable<WorkshopDocument["reference"]>;
export function orientation(ref: Placement) {
    return new Euler(ref.pitch ?? 0, ref.yaw, ref.roll ?? 0, "YXZ");
}

export function aroundCenter(ref: Placement, patch: Partial<Placement>, center: Vector3) {
    const next = {...ref,...patch};
    const relative = (p: Placement) => center.clone().applyEuler(orientation(p)).multiplyScalar(p.scale);
    next.offset = new Vector3(...ref.offset).add(relative(ref)).sub(relative(next)).toArray();
    return next;
}

// Measure emitted panels in the same rest frame as their GLB. Some construction
// vertices are behind trim or inset glass and are never emitted at that location.
export function panelSamples(root: Object3D) {
    const samples = new Map<string, number[]>();
    const p = new Vector3();
    root.updateMatrixWorld(true);
    root.traverseVisible(mesh => {
        if (!(mesh instanceof Mesh) || !mesh.userData.hullPanel) return;
        const {position} = mesh.geometry.attributes;
        for (let i = 0; i < position.count; i++) {
            p.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
            const key = [p.x,p.y,p.z].map(x => Math.round(x*1e6)).join(",");
            if (!samples.has(key)) samples.set(key,p.toArray());
        }
    });
    if (!samples.size) throw Error("No panel vertices");
    return [...samples.values()];
}

// Copy triangles into the reference frame once. BVH indexing never touches the imported buffers.
export function referenceDistance(root: Object3D) {
    const xyz: number[] = [];
    const point = new Vector3(), matrix = new Matrix4();
    root.updateMatrixWorld(true);
    root.traverseVisible(mesh => {
        if (!(mesh instanceof Mesh) || mesh.userData.kolmoColliderOnly || mesh.userData.khrColliderOnly ||
            mesh.userData.colliderOnly || mesh.material.visible === false) return;
        const { index, attributes, drawRange } = mesh.geometry;
        const end = Math.min(index?.count ?? attributes.position.count, drawRange.start + drawRange.count);
        for (let k = 0; k < (mesh instanceof InstancedMesh ? mesh.count : 1); k++) {
            if (mesh instanceof InstancedMesh) {
                mesh.getMatrixAt(k, matrix);
                matrix.premultiply(mesh.matrixWorld);
            } else matrix.copy(mesh.matrixWorld);
            for (let i = drawRange.start; i + 2 < end; i += 3) {
                for (let j = i; j < i + 3; j++) {
                    mesh.getVertexPosition(index ? index.getX(j) : j, point).applyMatrix4(matrix);
                    xyz.push(point.x, point.y, point.z);
                }
            }
        }
    });
    if (!xyz.length) throw Error("No visible reference triangles");
    const tree = new MeshBVH(new BufferGeometry().setAttribute("position", new Float32BufferAttribute(xyz, 3)));
    return (vertices: number[][], ref: Placement) => {
        const offset = new Vector3().fromArray(ref.offset), inverse = new Quaternion().setFromEuler(orientation(ref)).invert();
        let squares = 0, peak = 0;
        for (const v of vertices) {
            point.fromArray(v).sub(offset).applyQuaternion(inverse).divideScalar(ref.scale);
            const mm = tree.closestPointToPoint(point)!.distance * ref.scale * 1000;
            squares += mm * mm;
            peak = Math.max(peak, mm);
        }
        return { rms: Math.sqrt(squares / vertices.length), peak };
    };
}
