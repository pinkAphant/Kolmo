import { BoxGeometry, Mesh, MeshStandardMaterial, Group } from "three";
import { disposeObjectTree } from "../../src/cad/presentation.ts";
import { createSettlementGeometryLibrary } from "../../src/Settlement.tsx";
import { createC12MaterialLibrary } from "../../src/buildings/index.ts";
import { createC12WindowGlassGeometry } from "../../src/buildings/placement.ts";
import type { Plan } from "../../src/net/workshop.ts";
import type { Preview } from "./ThumbnailCache.ts";

type Timber = { position: [number, number, number]; size: [number, number, number]; color: string };
export const crateParts: Timber[] = [
    { position: [0, 0.35, 0], size: [1.04, 0.64, 0.68], color: "#402e25" },
    ...[0, 1, 2, 3, 4].map((i): Timber => ({
        position: [0, 0.075 + i * 0.14, 0], size: [1.06, 0.13, 0.7], color: i % 2 ? "#975738" : "#b87849",
    })),
    ...[-0.41, 0.41].map((x): Timber => ({ position: [x, 0.36, 0], size: [0.075, 0.72, 0.74], color: "#263537" })),
    { position: [0, 0.47, 0.369], size: [0.14, 0.17, 0.045], color: "#d6a74f" },
];

export function placementPreview(plan: Plan): Preview {
    const scene = new Group();
    if (plan === "Crate") {
        for (const part of crateParts) {
            const mesh = new Mesh(new BoxGeometry(...part.size), new MeshStandardMaterial({ color: part.color, flatShading: true }));
            mesh.position.set(...part.position);
            scene.add(mesh);
        }
    } else {
        const geometry = createSettlementGeometryLibrary();
        const material = createC12MaterialLibrary("rambler");
        for (const kind of Object.keys(geometry) as (keyof typeof geometry)[]) {
            if (kind === plan || (plan === "Doorway" && kind === "DoorLeaf"))
                scene.add(new Mesh(geometry[kind], material[kind]));
            else {
                geometry[kind].dispose();
                material[kind].dispose();
            }
        }
        if (plan === "Wall") scene.add(new Mesh(createC12WindowGlassGeometry(), new MeshStandardMaterial({
            color: "#79c4da", opacity: 0.37, transparent: true, roughness: 0.08, metalness: 0.18, depthWrite: false,
        })));
    }
    return { scene, dispose: () => disposeObjectTree(scene) };
}
