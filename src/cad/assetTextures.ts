import * as THREE from "three";

/**
 * Preserves nearest-neighbor pixel/ordered-RGB-dithered textures (`THREE.NearestFilter`) on loaded `.glb` hierarchies.
 */
export function preserveNearestTextures(root: THREE.Object3D, forceNearest = false): number {
    let updated = 0;
    const seen = new Set<THREE.Texture>();
    const texFields = ["map", "emissiveMap", "roughnessMap", "metalnessMap", "normalMap", "aoMap"] as const;

    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
            const rec = mat as unknown as Record<string, unknown>;
            for (const key of texFields) {
                const tex = rec[key] as THREE.Texture | undefined;
                if (!tex || !tex.isTexture || seen.has(tex)) continue;
                seen.add(tex);
                const alreadyNearest =
                    tex.magFilter === THREE.NearestFilter ||
                    tex.minFilter === THREE.NearestFilter ||
                    tex.minFilter === THREE.NearestMipmapNearestFilter;
                if (forceNearest || alreadyNearest) {
                    tex.magFilter = THREE.NearestFilter;
                    tex.minFilter = THREE.NearestFilter;
                    tex.generateMipmaps = false;
                    tex.anisotropy = 1;
                    tex.needsUpdate = true;
                    updated += 1;
                }
            }
        }
    });
    return updated;
}
