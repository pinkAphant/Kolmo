import * as THREE from "three";

/**
 * The head can be part of the very same skin as the hands and torso. Make a
 * view-local index buffer from bone weights, leaving the asset and peers alone.
 * Groups and draw ranges are expressed in indices, so rebase both after removal.
 */
function bodyGeometry(mesh: THREE.SkinnedMesh, head: Set<THREE.Object3D>) {
    const source = mesh.geometry;
    const { skinIndex, skinWeight } = source.attributes;
    if (!skinIndex || !skinWeight || !mesh.skeleton.bones.some((bone) => head.has(bone))) return;
    const weights = new Float32Array(skinIndex.count);
    for (let v = 0; v < weights.length; v++) {
        let weight = 0;
        for (let i = 0; i < 4; i++) {
            const bone = mesh.skeleton.bones[skinIndex.getComponent(v, i)];
            if (bone && head.has(bone)) weight += skinWeight.getComponent(v, i);
        }
        weights[v] = weight;
    }
    const count = source.index?.count ?? weights.length;
    const offset = new Uint32Array(count + 1);
    const body: number[] = [];
    for (let i = 0; i + 2 < count; i += 3) {
        const a = source.index?.getX(i) ?? i;
        const b = source.index?.getX(i + 1) ?? i + 1;
        const c = source.index?.getX(i + 2) ?? i + 2;
        // Include the jaw seam even where the skin blends into the neck.
        if (Math.max(weights[a]!, weights[b]!, weights[c]!) < 0.25) body.push(a, b, c);
        offset[i + 3] = body.length;
    }
    if (body.length === count) return;
    const geometry = source.clone();
    geometry.setIndex(body);
    const at = (index: number) => offset[Math.min(index, count)]!;
    geometry.clearGroups();
    for (const group of source.groups) {
        const start = at(group.start);
        const size = at(group.start + group.count) - start;
        if (size) geometry.addGroup(start, size, group.materialIndex);
    }
    const { start, count: limit } = source.drawRange;
    geometry.setDrawRange(at(start), at(start + limit) - at(start));
    return geometry;
}

export function applyFirstPersonIndices(root: THREE.Object3D, head: THREE.Object3D): () => void {
    const bones = new Set<THREE.Object3D>();
    head.traverse((node) => bones.add(node));
    const restore: (() => void)[] = [];
    root.traverse((node) => {
        const mesh = node as THREE.SkinnedMesh;
        if (!mesh.isSkinnedMesh) return;
        const original = mesh.geometry;
        const body = bodyGeometry(mesh, bones);
        if (!body) return;
        mesh.geometry = body;
        restore.push(() => {
            if (mesh.geometry === body) mesh.geometry = original;
            body.dispose();
        });
    });
    return () => {
        for (const reset of restore) reset();
    };
}
