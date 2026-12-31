import { type SolidProfile } from "@khr3/cad";
import { profileSolid } from "@khr3/cad";
import { type Vec2 } from "@khr3/cad/mesh";
import { Group, Mesh, MeshStandardMaterial } from "three";
import type { KolmoAssetBundle } from "./bundle.ts";

export const profileStocks = {
    disk: { diameterM: 0.48, boreM: 0.2, heightM: 0.08, segments: 32 },
    "pipe-collar": { diameterM: 0.36, boreM: 0.2, heightM: 0.18, segments: 12 },
    arch: { diameterM: 2.4, boreM: 1.32, heightM: 0.24, segments: 6 },
    "door-opening": { widthM: 1.8, heightM: 2.6, openingWidthM: 0.96, openingHeightM: 2.1, depthM: 0.2 },
    "perforated-plate": { widthM: 1.2, heightM: 0.6, boreM: 0.2, depthM: 0.06 },
};
export type ProfileProp = keyof typeof profileStocks;
export const roundStock = profileStocks.disk;

/** Resolution is a discrete drawing choice, independent of the spatial handles. */
export function segmentField(key: string) {
    if (!key.startsWith("props/")) return;
    const stock = profileStocks[key.slice(6) as ProfileProp];
    if (stock && "segments" in stock) return { min: 3, max: 120, stock: stock.segments };
}

function buildProp(
    name: string,
    profile: SolidProfile,
    depthM: number,
    constructionPoints: KolmoAssetBundle["constructionPoints"],
): KolmoAssetBundle {
    const { geometry, colliders, mass, centerOfMass } = profileSolid({ name, profile, depthM, densityKgM3: 950 });
    const scene = new Group();
    const body = new Group();
    body.name = name;
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: 0x10978c, roughness: 0.45, flatShading: true }));
    mesh.name = name + "Surface";
    mesh.castShadow = mesh.receiveShadow = true;
    body.add(mesh);
    scene.add(body);
    return {
        scene,
        bodies: [
            {
                nodeName: name,
                object: body,
                joint: null,
                isKinematic: false,
                role: "prop",
                mass,
                centerOfMass,
                localPosition: [0, 0, 0],
                localQuaternion: [0, 0, 0, 1],
                colliders,
            },
        ],
        wheels: [],
        propellers: [],
        sockets: {},
        socketPoses: {},
        totalDynamicMass: mass,
        centerOfMass,
        constructionPoints,
    };
}

export function compileProfileProp(id: ProfileProp, values: Record<string, number> = {}): KolmoAssetBundle {
    const stock = profileStocks[id];
    if ("diameterM" in stock) {
        const { diameterM, boreM, heightM, segments } = { ...stock, ...values };
        const arch = id === "arch";
        const r = diameterM / 2,
            half = heightM / 2;
        return buildProp(
            arch ? "Arch" : id === "disk" ? "Disk" : "Collar",
            { kind: arch ? "arch" : "annulus", diameterM, boreM, segments },
            heightM,
            {
                diameterM: { position: arch ? [r, 0, half] : [r, half, 0], tangent: [0.5, 0, 0] },
                boreM: { position: arch ? [-boreM / 2, 0, half] : [-boreM / 2, half, 0], tangent: [-0.5, 0, 0] },
                heightM: arch
                    ? { position: [0, r, half], tangent: [0, 0, 0.5] }
                    : { position: [0, half, r], tangent: [0, 0.5, 0] },
            },
        );
    }
    const { widthM, heightM, depthM } = { ...stock, ...values };
    const w = widthM / 2,
        h = heightM / 2,
        t = depthM / 2;
    const points: NonNullable<KolmoAssetBundle["constructionPoints"]> = {
        widthM: { position: [w, 0, t], tangent: [0.5, 0, 0] },
        heightM: { position: [0, h, t], tangent: [0, 0.5, 0] },
        depthM: { position: [-w, h, t], tangent: [0, 0, 0.5] },
    };
    if ("openingWidthM" in stock) {
        const { openingWidthM, openingHeightM } = { ...stock, ...values };
        return buildProp("DoorFrame", { kind: "door", widthM, heightM, openingWidthM, openingHeightM }, depthM, {
            ...points,
            openingWidthM: { position: [-openingWidthM / 2, -h, t], tangent: [-0.5, 0, 0] },
            openingHeightM: { position: [openingWidthM / 2, openingHeightM - h, t], tangent: [0, 1, 0] },
        });
    }
    const r = (values.boreM ?? stock.boreM) / 2;
    const holes = [-w / 2, w / 2].map((x) => {
        const d = r * Math.SQRT1_2;
        return [
            [x + r, 0],
            [x + d, d],
            [x, r],
            [x - d, d],
            [x - r, 0],
            [x - d, -d],
            [x, -r],
            [x + d, -d],
        ] satisfies Vec2[];
    });
    return buildProp(
        "Plate",
        {
            kind: "perforated",
            outline: [
                [-w, -h],
                [w, -h],
                [w, h],
                [-w, h],
            ],
            holes,
        },
        depthM,
        {
            ...points,
            boreM: { position: [-w / 2 - r, 0, t], tangent: [-0.5, 0, 0] },
        },
    );
}

export function compileRoundProp(values: Partial<typeof roundStock> = {}) {
    return compileProfileProp("disk", values);
}
