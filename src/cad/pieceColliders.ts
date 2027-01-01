import * as THREE from "three";
import { implicitCollider, primitiveCollider } from "@khr3/cad";
import { computeRelativePose, extractMeshColliderShape, type KhrColliderShape, type KhrColliderSpec } from "@khr3/core/bundle";

/** Convex cells a builder has already cut for one mesh, centered in that mesh's frame. */
export type PieceCell = { readonly shape: KhrColliderShape; readonly center: readonly [number, number, number] };
export type ColliderSurface = Pick<KhrColliderSpec, "friction" | "restitution">;

/** Meshes a body owns, stopping at nested bodies. Hull panels win, so trim inside them stays non-solid. */
export function ownedPieceMeshes(
    body: THREE.Object3D,
    isOtherBody: (o: THREE.Object3D) => boolean,
    cells: ReadonlyMap<string, readonly PieceCell[]> = new Map(),
): THREE.Mesh[] {
    const owned: THREE.Mesh[] = [];
    const walk = (o: THREE.Object3D) => {
        if (o !== body && isOtherBody(o)) return;
        if (o instanceof THREE.Mesh) owned.push(o);
        o.children.forEach(walk);
    };
    walk(body);
    const panels = owned.filter((m) => m.userData.hullPanel !== undefined || cells.has(m.name));
    return panels.length ? panels : owned;
}

/**
 * A body's colliders from its own CAD solids: an exact @khr3/cad primitive where the geometry declares one,
 * otherwise the builder's convex cells or the mesh's convex hull, promoted by implicitCollider when exact.
 */
export function pieceColliders(
    body: THREE.Object3D,
    isOtherBody: (o: THREE.Object3D) => boolean,
    surface: ColliderSurface,
    cells: ReadonlyMap<string, readonly PieceCell[]> = new Map(),
): KhrColliderSpec[] {
    const props = { ...surface, staticFriction: surface.friction, dynamicFriction: surface.friction };
    return ownedPieceMeshes(body, isOtherBody, cells).flatMap((mesh) => {
        const primitive = !cells.has(mesh.name) && primitiveCollider(mesh, body);
        if (primitive) return [{ ...primitive, ...props }];
        const { localPosition, localQuaternion } = computeRelativePose(body, mesh);
        const pieces = cells.get(mesh.name) ??
            [{ shape: extractMeshColliderShape(mesh, mesh === body ? mesh.name + "_solid" : mesh.name, true), center: [0, 0, 0] as const }];
        return pieces.map(({ shape, center }) => implicitCollider({
            shape,
            localPosition: new THREE.Vector3(...center).applyQuaternion(new THREE.Quaternion(...localQuaternion))
                .add(new THREE.Vector3(...localPosition)).toArray(),
            localQuaternion,
            ...props,
        }));
    });
}
