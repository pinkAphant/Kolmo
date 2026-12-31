import { analyzeGeometry } from "@khr3/cad";
import { boxMassProperties } from "@khr3/cad/mass";
import { implicitCollider, primitiveCollider } from "@khr3/cad";
import { boxPart, qMm, revolvePart, type Vec2 } from "@khr3/cad/mesh";
import type { KhrBodySpec, KhrColliderSpec } from "@khr3/core/bundle";
import { Box3, Group, Mesh, MeshStandardMaterial, Vector3, type Material } from "three";
import type { KolmoAssetBundle } from "./bundle.ts";

export interface IslandPropDimMm {
    readonly id: string;
    readonly label: string;
    readonly stockMm: number;
    readonly minMm: number;
    readonly maxMm: number;
}

export type IslandPropCategory = "trees" | "plants" | "lights" | "garden" | "furniture" | "fences";

export interface IslandPropSpec {
    readonly id: IslandPropId;
    readonly label: string;
    readonly category: IslandPropCategory;
    readonly densityKgM3: number;
    readonly dimsMm: readonly IslandPropDimMm[];
}

export type IslandPropId =
    | "round-tree"
    | "pine-tree"
    | "stout-palm"
    | "bamboo-grove"
    | "shrub-cluster"
    | "flower-bed"
    | "mushroom-cluster"
    | "wood-lantern"
    | "stone-lantern"
    | "planter-box"
    | "water-bucket"
    | "stepping-stones"
    | "garden-rock"
    | "park-bench"
    | "picnic-table"
    | "timber-fence"
    | "torii-gate"
    | "footbridge"
    | "storage-barrel";

const mm = (n: number): number => qMm(Math.round(n) * 0.001);

function dim(id: string, label: string, stockMm: number, minFrac = 0.72, maxFrac = 1.35): IslandPropDimMm {
    return {
        id,
        label,
        stockMm,
        minMm: Math.round((stockMm * minFrac) / 10) * 10,
        maxMm: Math.round((stockMm * maxFrac) / 10) * 10,
    };
}

export const ISLAND_PROP_SPECS: Readonly<Record<IslandPropId, IslandPropSpec>> = {
    "round-tree": {
        id: "round-tree",
        label: "Round tree",
        category: "trees",
        densityKgM3: 620,
        dimsMm: [dim("heightMm", "Height", 3200), dim("canopyMm", "Canopy", 2200), dim("trunkMm", "Trunk", 420)],
    },
    "pine-tree": {
        id: "pine-tree",
        label: "Fir tree",
        category: "trees",
        densityKgM3: 580,
        dimsMm: [dim("heightMm", "Height", 3600), dim("canopyMm", "Canopy", 1900), dim("trunkMm", "Trunk", 360)],
    },
    "stout-palm": {
        id: "stout-palm",
        label: "Stout palm",
        category: "trees",
        densityKgM3: 610,
        dimsMm: [dim("heightMm", "Height", 3100), dim("canopyMm", "Fronds", 2500), dim("trunkMm", "Trunk", 440)],
    },
    "bamboo-grove": {
        id: "bamboo-grove",
        label: "Bamboo grove",
        category: "trees",
        densityKgM3: 540,
        dimsMm: [dim("heightMm", "Height", 3000), dim("widthMm", "Spread", 920), dim("culmMm", "Culm", 110)],
    },
    "shrub-cluster": {
        id: "shrub-cluster",
        label: "Grass tuft",
        category: "plants",
        densityKgM3: 420,
        dimsMm: [dim("widthMm", "Spread", 960), dim("heightMm", "Height", 680), dim("depthMm", "Depth", 880)],
    },
    "flower-bed": {
        id: "flower-bed",
        label: "Flower bed",
        category: "plants",
        densityKgM3: 480,
        dimsMm: [dim("widthMm", "Width", 1100), dim("heightMm", "Height", 520), dim("depthMm", "Depth", 760)],
    },
    "mushroom-cluster": {
        id: "mushroom-cluster",
        label: "Mushrooms",
        category: "plants",
        densityKgM3: 460,
        dimsMm: [dim("widthMm", "Spread", 640), dim("heightMm", "Height", 460), dim("capMm", "Main cap", 340)],
    },
    "wood-lantern": {
        id: "wood-lantern",
        label: "Wood lantern",
        category: "lights",
        densityKgM3: 640,
        dimsMm: [dim("heightMm", "Height", 1080), dim("widthMm", "Width", 420), dim("depthMm", "Depth", 420)],
    },
    "stone-lantern": {
        id: "stone-lantern",
        label: "Stone lantern",
        category: "lights",
        densityKgM3: 2200,
        dimsMm: [dim("heightMm", "Height", 1560), dim("roofMm", "Roof", 780), dim("baseMm", "Pedestal", 620)],
    },
    "planter-box": {
        id: "planter-box",
        label: "Planter box",
        category: "garden",
        densityKgM3: 760,
        dimsMm: [dim("widthMm", "Width", 920), dim("heightMm", "Height", 740), dim("depthMm", "Depth", 920)],
    },
    "water-bucket": {
        id: "water-bucket",
        label: "Wooden tub",
        category: "garden",
        densityKgM3: 740,
        dimsMm: [dim("diameterMm", "Diameter", 580), dim("heightMm", "Height", 460)],
    },
    "stepping-stones": {
        id: "stepping-stones",
        label: "Stepping slab",
        category: "garden",
        densityKgM3: 2350,
        dimsMm: [dim("widthMm", "Width", 1200), dim("heightMm", "Thickness", 140), dim("depthMm", "Depth", 740)],
    },
    "garden-rock": {
        id: "garden-rock",
        label: "Garden boulder",
        category: "garden",
        densityKgM3: 2400,
        dimsMm: [dim("widthMm", "Width", 940), dim("heightMm", "Height", 780), dim("depthMm", "Depth", 820)],
    },
    "park-bench": {
        id: "park-bench",
        label: "Park bench",
        category: "furniture",
        densityKgM3: 680,
        dimsMm: [dim("widthMm", "Length", 1560), dim("heightMm", "Height", 840), dim("depthMm", "Depth", 620)],
    },
    "picnic-table": {
        id: "picnic-table",
        label: "Garden table",
        category: "furniture",
        densityKgM3: 700,
        dimsMm: [dim("widthMm", "Length", 1680), dim("heightMm", "Height", 760), dim("depthMm", "Width", 1440)],
    },
    "storage-barrel": {
        id: "storage-barrel",
        label: "Cask barrel",
        category: "furniture",
        densityKgM3: 720,
        dimsMm: [dim("diameterMm", "Belly", 660), dim("heightMm", "Height", 880)],
    },
    "timber-fence": {
        id: "timber-fence",
        label: "Timber fence",
        category: "fences",
        densityKgM3: 640,
        dimsMm: [dim("widthMm", "Span", 1800), dim("heightMm", "Height", 960), dim("postMm", "Post", 130)],
    },
    "torii-gate": {
        id: "torii-gate",
        label: "Torii gate",
        category: "fences",
        densityKgM3: 690,
        dimsMm: [dim("widthMm", "Span", 2800), dim("heightMm", "Height", 2700), dim("columnMm", "Pillar", 240)],
    },
    footbridge: {
        id: "footbridge",
        label: "Wood footbridge",
        category: "fences",
        densityKgM3: 710,
        dimsMm: [dim("widthMm", "Walkway", 1600), dim("heightMm", "Rail height", 980), dim("depthMm", "Span", 2800)],
    },
};

export const ISLAND_PROP_IDS = Object.keys(ISLAND_PROP_SPECS) as IslandPropId[];

export function isIslandPropId(id: string): id is IslandPropId {
    return Object.hasOwn(ISLAND_PROP_SPECS, id);
}

function mat(name: string, hex: number, roughness = 0.82, metalness = 0.02, emissive = 0x000000): MeshStandardMaterial {
    const m = new MeshStandardMaterial({
        name,
        color: hex,
        roughness,
        metalness,
        flatShading: true,
    });
    if (emissive) {
        m.emissive.setHex(emissive);
        m.emissiveIntensity = 0.45;
    }
    return m;
}

class PropRigBuilder {
    readonly body: Group;
    readonly colliders: KhrColliderSpec[] = [];
    readonly densityKgM3: number;

    constructor(name: string, densityKgM3: number) {
        this.body = new Group();
        this.body.name = name;
        this.densityKgM3 = densityKgM3;
    }

    /** Chamfered box resting with center at `[cxMm, cyMm, czMm]` and exact analytic `box` collider. */
    box(
        partName: string,
        sizeMm: [number, number, number],
        centerMm: [number, number, number],
        material: Material,
        rotYRad = 0,
    ): Mesh {
        const size: [number, number, number] = [mm(sizeMm[0]), mm(sizeMm[1]), mm(sizeMm[2])];
        const pos: [number, number, number] = [mm(centerMm[0]), mm(centerMm[1]), mm(centerMm[2])];
        const mesh = boxPart(partName, size, pos, material, true);
        if (rotYRad !== 0) mesh.rotation.y = rotYRad;
        this.body.add(mesh);
        const col = primitiveCollider(mesh, this.body);
        if (col) {
            col.density = this.densityKgM3;
            this.colliders.push(col);
        }
        return mesh;
    }

    /** Watertight revolved lathe around `+Y` placed at `[cxMm, yBaseMm, czMm]`. */
    lathe(
        partName: string,
        profileMm: readonly [number, number][],
        segments: number,
        baseMm: [number, number, number],
        material: Material,
        colliderMode: "cylinder" | "cone" | "sphere" | "hull" | "none" = "cylinder",
    ): Mesh {
        const profileM: Vec2[] = profileMm.map(([r, y]) => [mm(r), mm(y)]);
        const mesh = revolvePart(partName, profileM, segments, material, true);
        mesh.position.set(mm(baseMm[0]), mm(baseMm[1]), mm(baseMm[2]));
        this.body.add(mesh);
        if (colliderMode !== "none") {
            let maxR = 0;
            let minY = Infinity;
            let maxY = -Infinity;
            for (const [r, y] of profileM) {
                if (r > maxR) maxR = r;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
            const h = Math.max(0.01, maxY - minY);
            const cy = mesh.position.y + (minY + maxY) * 0.5;
            if (colliderMode === "sphere") {
                const rad = Math.max(0.02, Math.min(maxR, h * 0.5));
                this.colliders.push({
                    shape: { type: "sphere", radius: rad },
                    localPosition: [mesh.position.x, cy, mesh.position.z],
                    localQuaternion: [0, 0, 0, 1],
                    density: this.densityKgM3,
                });
            } else if (colliderMode === "cone") {
                const yTol = Math.max(1e-4, h * 0.12);
                let rBot = 0;
                let rTop = 0;
                for (const [r, y] of profileM) {
                    if (y <= minY + yTol && r > rBot) rBot = r;
                    if (y >= maxY - yTol && r > rTop) rTop = r;
                }
                if (rBot <= 1e-4 && rTop <= 1e-4) rBot = maxR;
                this.colliders.push({
                    shape: { type: "cylinder", radiusBottom: rBot, radiusTop: rTop, height: h },
                    localPosition: [mesh.position.x, cy, mesh.position.z],
                    localQuaternion: [0, 0, 0, 1],
                    density: this.densityKgM3,
                });
            } else if (colliderMode === "cylinder") {
                this.colliders.push({
                    shape: { type: "cylinder", radiusBottom: maxR, radiusTop: maxR, height: h },
                    localPosition: [mesh.position.x, cy, mesh.position.z],
                    localQuaternion: [0, 0, 0, 1],
                    density: this.densityKgM3,
                });
            } else {
                const posAttr = mesh.geometry.getAttribute("position");
                const verts = new Float32Array(posAttr.count * 3);
                for (let i = 0; i < posAttr.count; i++) {
                    verts[3 * i] = posAttr.getX(i);
                    verts[3 * i + 1] = posAttr.getY(i);
                    verts[3 * i + 2] = posAttr.getZ(i);
                }
                this.colliders.push(
                    implicitCollider({
                        shape: { type: "convexHull", vertices: verts, meshNodeName: partName },
                        localPosition: [mesh.position.x, mesh.position.y, mesh.position.z],
                        localQuaternion: [0, 0, 0, 1],
                        density: this.densityKgM3,
                    }),
                );
            }
        }
        return mesh;
    }

    finish(constructionPoints: NonNullable<KolmoAssetBundle["constructionPoints"]>): KolmoAssetBundle {
        const scene = new Group();
        scene.add(this.body);
        scene.updateMatrixWorld(true);

        let totalMass = 0;
        const weightedCom = new Vector3();
        for (const col of this.colliders) {
            const s = col.shape;
            let vol = 0.01;
            if (s.type === "box") vol = s.size[0] * s.size[1] * s.size[2];
            else if (s.type === "cylinder") vol = Math.PI * s.radiusBottom * s.radiusTop * s.height;
            else if (s.type === "sphere") vol = (4 / 3) * Math.PI * s.radius ** 3;
            else if (s.type === "capsule")
                vol = Math.PI * s.radiusBottom ** 2 * s.height + (4 / 3) * Math.PI * s.radiusBottom ** 3;
            else if (s.type === "convexHull") {
                const b = new Box3().setFromArray(s.vertices);
                const sz = b.getSize(new Vector3());
                vol = Math.max(0.001, sz.x * sz.y * sz.z * 0.52);
            }
            const m = Math.max(0.05, vol * this.densityKgM3);
            totalMass += m;
            weightedCom.addScaledVector(new Vector3(...col.localPosition), m);
        }
        if (totalMass > 0) weightedCom.divideScalar(totalMass);
        else totalMass = boxMassProperties([0.4, 0.4, 0.4], this.densityKgM3).mass;

        const centerOfMass: [number, number, number] = [
            Number(weightedCom.x.toFixed(4)),
            Number(weightedCom.y.toFixed(4)),
            Number(weightedCom.z.toFixed(4)),
        ];
        const bodySpec: KhrBodySpec = {
            nodeName: this.body.name,
            object: this.body,
            joint: null,
            isKinematic: false,
            mass: Number(totalMass.toFixed(3)),
            centerOfMass,
            localPosition: [0, 0, 0],
            localQuaternion: [0, 0, 0, 1],
            colliders: this.colliders,
        };
        return {
            scene,
            bodies: [bodySpec],
            wheels: [],
            propellers: [],
            sockets: {},
            socketPoses: {},
            totalDynamicMass: bodySpec.mass!,
            centerOfMass,
            constructionPoints,
        };
    }
}

function resolveDimsMm(id: IslandPropId, values: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const d of ISLAND_PROP_SPECS[id].dimsMm) {
        const raw = values[d.id] ?? d.stockMm;
        out[d.id] = Math.round(raw);
    }
    return out;
}

export function compileIslandProp(id: IslandPropId, values: Record<string, number> = {}): KolmoAssetBundle {
    const spec = ISLAND_PROP_SPECS[id];
    const p = resolveDimsMm(id, values);
    const rig = new PropRigBuilder(
        spec.id
            .split("-")
            .map((s) => s[0]!.toUpperCase() + s.slice(1))
            .join(""),
        spec.densityKgM3,
    );

    const bark = mat("Bark", 0x6b4428, 0.88);
    const darkWood = mat("TimberDark", 0x5c3a22, 0.84);
    const warmWood = mat("TimberWarm", 0xb87b46, 0.78);
    const cedarRed = mat("LacquerRed", 0xc8432e, 0.66);
    const leafRich = mat("LeafRich", 0x4ba639, 0.78);
    const leafBright = mat("LeafBright", 0x6ac443, 0.75);
    const pineDeep = mat("PineDeep", 0x287d4b, 0.82);
    const stoneWarm = mat("StoneWarm", 0x8f949e, 0.9);
    const stoneDark = mat("StoneDark", 0x686e78, 0.92);
    const paperGlow = mat("LanternPaper", 0xfff0c2, 0.55, 0, 0xffc864);
    const iron = mat("IronBand", 0x353b42, 0.52, 0.55);
    const soil = mat("GardenSoil", 0x4d3423, 0.95);
    const waterMat = mat("TubWater", 0x38a3d1, 0.25, 0.05);

    switch (id) {
        case "round-tree": {
            const H = p.heightMm!,
                C = p.canopyMm!,
                T = p.trunkMm!;
            const trunkTop = Math.round(H * 0.48);
            const rBase = Math.round(T * 0.68),
                rWaist = Math.round(T * 0.36);
            rig.lathe(
                "Trunk",
                [
                    [0, 0],
                    [rBase, 0],
                    [Math.round(T * 0.48), Math.round(trunkTop * 0.28)],
                    [rWaist, trunkTop],
                    [0, trunkTop],
                ],
                12,
                [0, 0, 0],
                bark,
                "cylinder",
            );
            const cBase = Math.round(H * 0.38);
            const cH = H - cBase;
            const rC = Math.round(C * 0.5);
            rig.lathe(
                "CanopyMain",
                [
                    [0, 0],
                    [Math.round(rC * 0.68), Math.round(cH * 0.12)],
                    [rC, Math.round(cH * 0.44)],
                    [Math.round(rC * 0.88), Math.round(cH * 0.76)],
                    [Math.round(rC * 0.46), Math.round(cH * 0.94)],
                    [0, cH],
                ],
                14,
                [0, cBase, 0],
                leafRich,
                "sphere",
            );
            rig.lathe(
                "CanopyCrown",
                [
                    [0, 0],
                    [Math.round(rC * 0.62), Math.round(cH * 0.16)],
                    [Math.round(rC * 0.72), Math.round(cH * 0.36)],
                    [0, Math.round(cH * 0.52)],
                ],
                12,
                [0, Math.round(cBase + cH * 0.48), 0],
                leafBright,
                "none",
            );
            return rig.finish({
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                canopyMm: { position: [C * 0.0005, 1.5, 0], tangent: [0.0005, 0, 0] },
                trunkMm: { position: [0, 0.5, T * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "pine-tree": {
            const H = p.heightMm!,
                C = p.canopyMm!,
                T = p.trunkMm!;
            const trunkH = Math.round(H * 0.32);
            rig.lathe(
                "Trunk",
                [
                    [0, 0],
                    [Math.round(T * 0.58), 0],
                    [Math.round(T * 0.38), trunkH],
                    [0, trunkH],
                ],
                12,
                [0, 0, 0],
                bark,
                "cylinder",
            );
            const tiers = [
                [0.2, 0.58, 1.0],
                [0.44, 0.8, 0.76],
                [0.66, 1.0, 0.5],
            ] as const;
            tiers.forEach(([y0, y1, wFrac], idx) => {
                const baseY = Math.round(H * y0);
                const th = Math.round(H * (y1 - y0));
                const tr = Math.round(C * 0.5 * wFrac);
                rig.lathe(
                    `Tier_${idx + 1}`,
                    [
                        [0, 0],
                        [tr, Math.round(th * 0.08)],
                        [Math.round(tr * 0.55), Math.round(th * 0.58)],
                        [0, th],
                    ],
                    12,
                    [0, baseY, 0],
                    idx === 2 ? leafRich : pineDeep,
                    "cone",
                );
            });
            return rig.finish({
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                canopyMm: { position: [C * 0.0005, 1.0, 0], tangent: [0.0005, 0, 0] },
                trunkMm: { position: [0, 0.4, T * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "stout-palm": {
            const H = p.heightMm!,
                C = p.canopyMm!,
                T = p.trunkMm!;
            const crownY = Math.round(H * 0.76);
            rig.lathe(
                "PalmTrunk",
                [
                    [0, 0],
                    [Math.round(T * 0.62), 0],
                    [Math.round(T * 0.48), Math.round(crownY * 0.25)],
                    [Math.round(T * 0.38), Math.round(crownY * 0.65)],
                    [Math.round(T * 0.44), crownY],
                    [0, crownY],
                ],
                12,
                [0, 0, 0],
                bark,
                "cylinder",
            );
            const frondLen = Math.round(C * 0.46);
            const frondW = Math.round(C * 0.16);
            const frondT = Math.max(60, Math.round(H * 0.04));
            for (let i = 0; i < 6; i++) {
                const yaw = (i * Math.PI) / 3;
                const reach = Math.round(frondLen * 0.46);
                rig.box(
                    `Frond_${i + 1}`,
                    [frondLen, frondT, frondW],
                    [Math.round(Math.cos(yaw) * reach), crownY + Math.round(frondT * 0.6), Math.round(-Math.sin(yaw) * reach)],
                    i % 2 === 0 ? leafBright : leafRich,
                    yaw,
                );
            }
            rig.lathe(
                "PalmCrown",
                [
                    [0, 0],
                    [Math.round(T * 0.56), Math.round((H - crownY) * 0.4)],
                    [0, H - crownY],
                ],
                10,
                [0, crownY, 0],
                leafBright,
                "sphere",
            );
            return rig.finish({
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                canopyMm: { position: [C * 0.0005, 2.2, 0], tangent: [0.0005, 0, 0] },
                trunkMm: { position: [0, 1.0, T * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "bamboo-grove": {
            const H = p.heightMm!,
                W = p.widthMm!,
                C = p.culmMm!;
            const bambooMat = mat("BambooCulm", 0x6ea83b, 0.64);
            rig.box("RootMound", [W, 70, W], [0, 35, 0], soil);
            const offsets = [
                [0, 0, 1.0],
                [-0.28, -0.2, 0.88],
                [0.27, -0.18, 0.94],
                [-0.18, 0.26, 0.82],
                [0.24, 0.22, 0.76],
            ] as const;
            offsets.forEach(([ox, oz, hFrac], idx) => {
                const ch = Math.round(H * hFrac);
                const r = Math.round(C * 0.5);
                const cx = Math.round(ox * W);
                const cz = Math.round(oz * W);
                rig.lathe(
                    `Culm_${idx + 1}`,
                    [
                        [0, 0],
                        [r, 0],
                        [Math.round(r * 0.86), ch - 50],
                        [0, ch - 50],
                    ],
                    12,
                    [cx, 50, cz],
                    bambooMat,
                    "cylinder",
                );
                rig.box(`LeafTuft_${idx + 1}`, [Math.round(C * 2.8), 90, Math.round(C * 1.8)], [cx, ch - 60, cz], leafBright, idx * 0.6);
            });
            return rig.finish({
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                widthMm: { position: [W * 0.0005, 0.035, 0], tangent: [0.0005, 0, 0] },
                culmMm: { position: [0, 1.2, C * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "shrub-cluster": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            const rMain = Math.round(Math.min(W, D) * 0.42);
            rig.lathe(
                "ShrubCore",
                [
                    [0, 0],
                    [Math.round(rMain * 0.85), 0],
                    [rMain, Math.round(H * 0.46)],
                    [Math.round(rMain * 0.68), Math.round(H * 0.86)],
                    [0, H],
                ],
                12,
                [0, 0, 0],
                leafRich,
                "sphere",
            );
            rig.box("ShrubLobeL", [Math.round(W * 0.46), Math.round(H * 0.66), Math.round(D * 0.52)], [-Math.round(W * 0.22), Math.round(H * 0.33), 0], leafBright, 0.3);
            rig.box("ShrubLobeR", [Math.round(W * 0.44), Math.round(H * 0.62), Math.round(D * 0.48)], [Math.round(W * 0.22), Math.round(H * 0.31), Math.round(D * 0.08)], leafBright, -0.35);
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.25, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.25, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "flower-bed": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            const bedH = Math.max(110, Math.round(H * 0.28));
            rig.box("SoilBed", [W, bedH, D], [0, Math.round(bedH * 0.5), 0], soil);
            rig.box("FoliageMat", [Math.round(W * 0.9), Math.round(H * 0.36), Math.round(D * 0.86)], [0, bedH + Math.round(H * 0.14), 0], leafRich);
            const blooms = [
                [-0.28, -0.18, 0xff6b8b],
                [0, 0.16, 0xffd24c],
                [0.28, -0.14, 0x8b7bff],
                [-0.14, 0.2, 0xffffff],
                [0.18, 0.2, 0xff8552],
            ] as const;
            const bloomH = Math.max(100, H - bedH);
            blooms.forEach(([bx, bz, hex], idx) => {
                rig.lathe(
                    `Bloom_${idx + 1}`,
                    [
                        [0, 0],
                        [34, 0],
                        [34, Math.round(bloomH * 0.55)],
                        [88, Math.round(bloomH * 0.72)],
                        [72, bloomH],
                        [0, bloomH],
                    ],
                    10,
                    [Math.round(bx * W), bedH - 10, Math.round(bz * D)],
                    mat(`Petal_${idx + 1}`, hex, 0.65),
                    "none",
                );
            });
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.08, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.08, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "mushroom-cluster": {
            const W = p.widthMm!,
                H = p.heightMm!,
                C = p.capMm!;
            const stemMat = mat("MushroomStem", 0xf5ecd8, 0.8);
            const capMat = mat("MushroomCap", 0xd94132, 0.68);
            rig.box("MossPad", [W, 44, W], [0, 22, 0], leafRich);
            const specs = [
                [0, 0, H, C],
                [-Math.round(W * 0.24), Math.round(W * 0.16), Math.round(H * 0.64), Math.round(C * 0.66)],
                [Math.round(W * 0.23), -Math.round(W * 0.14), Math.round(H * 0.54), Math.round(C * 0.56)],
            ] as const;
            specs.forEach(([mx, mz, mh, mc], idx) => {
                const stemH = Math.round(mh * 0.62);
                const stemR = Math.max(24, Math.round(mc * 0.22));
                rig.lathe(
                    `Stem_${idx + 1}`,
                    [
                        [0, 0],
                        [Math.round(stemR * 1.2), 0],
                        [stemR, stemH],
                        [0, stemH],
                    ],
                    12,
                    [mx, 30, mz],
                    stemMat,
                    "cylinder",
                );
                const capH = mh - stemH;
                rig.lathe(
                    `Cap_${idx + 1}`,
                    [
                        [0, 0],
                        [Math.round(mc * 0.5), 0],
                        [Math.round(mc * 0.44), Math.round(capH * 0.58)],
                        [0, capH],
                    ],
                    12,
                    [mx, 30 + stemH - 12, mz],
                    capMat,
                    "sphere",
                );
            });
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.022, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                capMm: { position: [0, 0.28, C * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "wood-lantern": {
            const H = p.heightMm!,
                W = p.widthMm!,
                D = p.depthMm!;
            const baseH = Math.round(H * 0.12);
            const roofH = Math.round(H * 0.16);
            const bodyH = H - baseH - roofH;
            rig.box("BasePlinth", [W, baseH, D], [0, Math.round(baseH * 0.5), 0], darkWood);
            rig.box(
                "PaperCore",
                [Math.round(W * 0.74), bodyH + 16, Math.round(D * 0.74)],
                [0, baseH + Math.round(bodyH * 0.5), 0],
                paperGlow,
            );
            const postW = Math.max(28, Math.round(W * 0.1));
            for (const sx of [-1, 1]) {
                for (const sz of [-1, 1]) {
                    rig.box(
                        `CornerPost_${sx > 0 ? "R" : "L"}${sz > 0 ? "F" : "B"}`,
                        [postW, bodyH + 16, postW],
                        [sx * Math.round(W * 0.4), baseH + Math.round(bodyH * 0.5), sz * Math.round(D * 0.4)],
                        darkWood,
                    );
                }
            }
            rig.box("RoofCap", [Math.round(W * 1.12), roofH, Math.round(D * 1.12)], [0, H - Math.round(roofH * 0.5), 0], darkWood);
            return rig.finish({
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                widthMm: { position: [W * 0.0005, 0.5, 0], tangent: [0.0005, 0, 0] },
                depthMm: { position: [0, 0.5, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "stone-lantern": {
            const H = p.heightMm!,
                R = p.roofMm!,
                B = p.baseMm!;
            const pedH = Math.round(H * 0.14);
            const colH = Math.round(H * 0.36);
            const lampH = Math.round(H * 0.22);
            const roofH = H - pedH - colH - lampH;
            rig.lathe(
                "Pedestal",
                [
                    [0, 0],
                    [Math.round(B * 0.5), 0],
                    [Math.round(B * 0.42), pedH],
                    [0, pedH],
                ],
                12,
                [0, 0, 0],
                stoneDark,
                "cylinder",
            );
            rig.lathe(
                "Column",
                [
                    [0, 0],
                    [Math.round(B * 0.22), 0],
                    [Math.round(B * 0.19), colH + 16],
                    [0, colH + 16],
                ],
                12,
                [0, pedH - 8, 0],
                stoneWarm,
                "cylinder",
            );
            const lampY = pedH + colH;
            rig.box("FireboxPlatform", [Math.round(R * 0.68), 64, Math.round(R * 0.68)], [0, lampY + 24, 0], stoneDark);
            rig.box("FireboxGlow", [Math.round(R * 0.46), lampH, Math.round(R * 0.46)], [0, lampY + Math.round(lampH * 0.5) + 20, 0], paperGlow);
            rig.lathe(
                "PagodaRoof",
                [
                    [0, 0],
                    [Math.round(R * 0.5), 0],
                    [Math.round(R * 0.26), Math.round(roofH * 0.68)],
                    [Math.round(R * 0.12), roofH],
                    [0, roofH],
                ],
                12,
                [0, lampY + lampH, 0],
                stoneDark,
                "cone",
            );
            return rig.finish({
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                roofMm: { position: [R * 0.0005, 1.1, 0], tangent: [0.0005, 0, 0] },
                baseMm: { position: [0, 0.1, B * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "planter-box": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            const tubH = Math.round(H * 0.54);
            rig.box("PlanterTub", [W, tubH, D], [0, Math.round(tubH * 0.5), 0], stoneWarm);
            rig.box("PlanterRim", [Math.round(W * 1.06), 64, Math.round(D * 1.06)], [0, tubH - 24, 0], stoneDark);
            rig.box("PlanterSoil", [Math.round(W * 0.86), 50, Math.round(D * 0.86)], [0, tubH - 12, 0], soil);
            const bushH = H - tubH + 30;
            rig.lathe(
                "TopiaryBall",
                [
                    [0, 0],
                    [Math.round(Math.min(W, D) * 0.34), Math.round(bushH * 0.35)],
                    [Math.round(Math.min(W, D) * 0.38), Math.round(bushH * 0.62)],
                    [0, bushH],
                ],
                12,
                [0, tubH - 20, 0],
                leafRich,
                "sphere",
            );
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.2, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.2, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "water-bucket": {
            const D = p.diameterMm!,
                H = p.heightMm!;
            const rTop = Math.round(D * 0.5),
                rBot = Math.round(D * 0.43);
            rig.lathe(
                "WoodenTub",
                [
                    [0, 0],
                    [rBot, 0],
                    [rTop, H],
                    [rTop - 36, H],
                    [rTop - 36, H - 70],
                    [0, H - 70],
                ],
                14,
                [0, 0, 0],
                warmWood,
                "cylinder",
            );
            rig.lathe(
                "HoopBand",
                [
                    [0, 0],
                    [rTop + 8, 0],
                    [rTop + 8, 36],
                    [0, 36],
                ],
                14,
                [0, Math.round(H * 0.62), 0],
                iron,
                "none",
            );
            rig.lathe(
                "WaterSurface",
                [
                    [0, 0],
                    [rTop - 38, 0],
                    [rTop - 38, 28],
                    [0, 28],
                ],
                14,
                [0, H - 82, 0],
                waterMat,
                "none",
            );
            return rig.finish({
                diameterMm: { position: [D * 0.0005, 0.23, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
            });
        }
        case "stepping-stones": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            rig.box("MainSlab", [Math.round(W * 0.62), H, Math.round(D * 0.78)], [-Math.round(W * 0.14), Math.round(H * 0.5), 0], stoneWarm);
            rig.box(
                "SideSlab",
                [Math.round(W * 0.44), Math.round(H * 0.86), Math.round(D * 0.64)],
                [Math.round(W * 0.26), Math.round(H * 0.43), Math.round(D * 0.1)],
                stoneDark,
                0.22,
            );
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.07, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.07, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "garden-rock": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            const r = Math.round(Math.min(W, D) * 0.48);
            rig.lathe(
                "BoulderMain",
                [
                    [0, 0],
                    [Math.round(r * 0.92), 0],
                    [r, Math.round(H * 0.34)],
                    [Math.round(r * 0.74), Math.round(H * 0.76)],
                    [Math.round(r * 0.3), H],
                    [0, H],
                ],
                7,
                [0, 0, 0],
                stoneWarm,
                "sphere",
            );
            rig.box(
                "BoulderShoulder",
                [Math.round(W * 0.52), Math.round(H * 0.52), Math.round(D * 0.5)],
                [Math.round(W * 0.2), Math.round(H * 0.26), Math.round(D * 0.12)],
                stoneDark,
                0.4,
            );
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.25, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.25, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "park-bench": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            const seatY = Math.round(H * 0.52);
            const legW = 74;
            for (const sx of [-1, 1]) {
                const lx = sx * Math.round(W * 0.4);
                rig.box(`LegFront_${sx > 0 ? "R" : "L"}`, [legW, seatY, legW], [lx, Math.round(seatY * 0.5), Math.round(D * 0.34)], darkWood);
                rig.box(`LegRear_${sx > 0 ? "R" : "L"}`, [legW, H, legW], [lx, Math.round(H * 0.5), -Math.round(D * 0.36)], darkWood);
                rig.box(`ArmRest_${sx > 0 ? "R" : "L"}`, [legW + 16, 48, Math.round(D * 0.82)], [lx, seatY + 160, -10], warmWood);
                rig.box(`ArmPost_${sx > 0 ? "R" : "L"}`, [legW, 170, legW], [lx, seatY + 80, Math.round(D * 0.34)], darkWood);
            }
            rig.box("SeatPlankFront", [W, 48, Math.round(D * 0.38)], [0, seatY + 12, Math.round(D * 0.18)], warmWood);
            rig.box("SeatPlankRear", [W, 48, Math.round(D * 0.38)], [0, seatY + 12, -Math.round(D * 0.16)], warmWood);
            rig.box("BackSlatTop", [W, Math.round(H * 0.2), 44], [0, H - Math.round(H * 0.12), -Math.round(D * 0.36)], warmWood);
            rig.box("BackSlatMid", [W, Math.round(H * 0.16), 44], [0, seatY + Math.round((H - seatY) * 0.45), -Math.round(D * 0.36)], warmWood);
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.44, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, -0.22], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.44, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "picnic-table": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            const topT = 56;
            const benchY = Math.round(H * 0.56);
            const tableSpanZ = Math.round(D * 0.54);
            rig.box("TableTop", [W, topT, tableSpanZ], [0, H - Math.round(topT * 0.5), 0], warmWood);
            const trestleH = H - topT + 16;
            for (const sx of [-1, 1]) {
                const lx = sx * Math.round(W * 0.34);
                rig.box(`Trestle_${sx > 0 ? "R" : "L"}`, [84, trestleH, Math.round(D * 0.44)], [lx, Math.round(trestleH * 0.5), 0], darkWood);
                rig.box(`SeatBeam_${sx > 0 ? "R" : "L"}`, [88, 64, D], [lx, benchY - 24, 0], darkWood);
            }
            for (const sz of [-1, 1]) {
                rig.box(
                    `BenchPlank_${sz > 0 ? "F" : "B"}`,
                    [W, 48, Math.round(D * 0.18)],
                    [0, benchY + 18, sz * Math.round(D * 0.41)],
                    warmWood,
                );
            }
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.72, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.42, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "storage-barrel": {
            const D = p.diameterMm!,
                H = p.heightMm!;
            const rBelly = Math.round(D * 0.5),
                rEnd = Math.round(D * 0.41);
            rig.lathe(
                "BarrelStaves",
                [
                    [0, 0],
                    [rEnd, 0],
                    [rBelly, Math.round(H * 0.35)],
                    [rBelly, Math.round(H * 0.65)],
                    [rEnd, H],
                    [0, H],
                ],
                14,
                [0, 0, 0],
                warmWood,
                "cylinder",
            );
            for (const frac of [0.18, 0.82]) {
                const bandR = Math.round(rEnd + (rBelly - rEnd) * 0.55) + 6;
                rig.lathe(
                    `IronHoop_${Math.round(frac * 100)}`,
                    [
                        [0, 0],
                        [bandR, 0],
                        [bandR, 38],
                        [0, 38],
                    ],
                    14,
                    [0, Math.round(H * frac), 0],
                    iron,
                    "none",
                );
            }
            return rig.finish({
                diameterMm: { position: [D * 0.0005, 0.44, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
            });
        }
        case "timber-fence": {
            const W = p.widthMm!,
                H = p.heightMm!,
                P = p.postMm!;
            for (const sx of [-1, 0, 1]) {
                rig.box(`FencePost_${sx + 1}`, [P, H, P], [sx * Math.round((W - P) * 0.5), Math.round(H * 0.5), 0], darkWood);
            }
            const railD = Math.max(46, Math.round(P * 0.45));
            rig.box("RailTop", [W, 76, railD], [0, Math.round(H * 0.76), 0], warmWood);
            rig.box("RailBottom", [W, 76, railD], [0, Math.round(H * 0.36), 0], warmWood);
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.52, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                postMm: { position: [0, 0.48, P * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "torii-gate": {
            const W = p.widthMm!,
                H = p.heightMm!,
                C = p.columnMm!;
            const colX = Math.round(W * 0.34);
            const lintelH = Math.round(C * 0.85);
            for (const sx of [-1, 1]) {
                rig.box(`BaseShoe_${sx > 0 ? "R" : "L"}`, [Math.round(C * 1.45), 140, Math.round(C * 1.45)], [sx * colX, 70, 0], stoneDark);
                rig.lathe(
                    `Pillar_${sx > 0 ? "R" : "L"}`,
                    [
                        [0, 0],
                        [Math.round(C * 0.5), 0],
                        [Math.round(C * 0.45), H - lintelH + 20],
                        [0, H - lintelH + 20],
                    ],
                    12,
                    [sx * colX, 120, 0],
                    cedarRed,
                    "cylinder",
                );
            }
            rig.box("NukiTieBeam", [Math.round(W * 0.86), Math.round(C * 0.62), Math.round(C * 0.7)], [0, Math.round(H * 0.78), 0], cedarRed);
            rig.box("KasagiTopBeam", [W, lintelH, Math.round(C * 1.25)], [0, H - Math.round(lintelH * 0.5), 0], darkWood);
            rig.box("ShimakiSubBeam", [Math.round(W * 0.94), Math.round(lintelH * 0.65), C], [0, H - lintelH - Math.round(lintelH * 0.28), 0], cedarRed);
            rig.box("GakuTablet", [Math.round(C * 1.1), Math.round(H * 0.14), Math.round(C * 0.75)], [0, Math.round(H * 0.85), 0], darkWood);
            return rig.finish({
                widthMm: { position: [W * 0.0005, 2.55, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0, H * 0.001, 0], tangent: [0, 0.001, 0] },
                columnMm: { position: [0.95, 1.2, C * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
        case "footbridge": {
            const W = p.widthMm!,
                H = p.heightMm!,
                D = p.depthMm!;
            const deckH = 140;
            rig.box("BridgeDeck", [W, deckH, D], [0, Math.round(deckH * 0.5), 0], warmWood);
            const postW = 96;
            const railH = H - deckH;
            for (const sx of [-1, 1]) {
                const rx = sx * Math.round((W - postW) * 0.5);
                for (const sz of [-1, 0, 1]) {
                    rig.box(
                        `BridgePost_${sx > 0 ? "R" : "L"}_${sz + 1}`,
                        [postW, railH + 24, postW],
                        [rx, deckH + Math.round(railH * 0.5) - 12, sz * Math.round((D - postW * 2) * 0.5)],
                        darkWood,
                    );
                }
                rig.box(`Handrail_${sx > 0 ? "R" : "L"}`, [postW + 16, 68, D], [rx, H - 34, 0], warmWood);
                rig.box(`Midrail_${sx > 0 ? "R" : "L"}`, [64, 56, D - postW], [rx, deckH + Math.round(railH * 0.48), 0], darkWood);
            }
            return rig.finish({
                widthMm: { position: [W * 0.0005, 0.07, 0], tangent: [0.0005, 0, 0] },
                heightMm: { position: [0.8, H * 0.001, 0], tangent: [0, 0.001, 0] },
                depthMm: { position: [0, 0.07, D * 0.0005], tangent: [0, 0, 0.0005] },
            });
        }
    }
}

/** Headless geometry + spatial-contact audit used by Workshop tests to enforce watertight, grounded, connected solids. */
export function auditIslandPropBundle(bundle: KolmoAssetBundle): {
    triangles: number;
    minY: number;
    islandCount: number;
    issues: string[];
} {
    const issues: string[] = [];
    bundle.scene.updateMatrixWorld(true);
    const boxes: Box3[] = [];
    let triangles = 0;
    const totalBox = new Box3();

    bundle.scene.traverse((obj) => {
        if (!(obj instanceof Mesh)) return;
        const diag = analyzeGeometry(obj.geometry);
        if (!diag.finite) issues.push(`${obj.name}: non-finite vertices`);
        if (diag.nonManifoldEdgeKeys.length > 0 || diag.boundaryEdgeKeys.length > 0) {
            issues.push(
                `${obj.name}: open/non-manifold edges (${diag.boundaryEdgeKeys.length}/${diag.nonManifoldEdgeKeys.length})`,
            );
        }
        if (diag.signedVolume <= 0) issues.push(`${obj.name}: non-positive volume`);
        triangles += (obj.geometry.index ?? obj.geometry.attributes.position).count / 3;
        const b = new Box3().setFromObject(obj);
        boxes.push(b);
        totalBox.union(b);
    });

    if (boxes.length === 0) issues.push("no meshes");
    if (Math.abs(totalBox.min.y) > 0.002) issues.push(`ungrounded minY=${totalBox.min.y.toFixed(4)}`);

    // Connected-component union-find across 2 mm AABB contact tolerance
    const parent = boxes.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    const pad = 0.002;
    for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i]!.clone().expandByScalar(pad);
        for (let j = i + 1; j < boxes.length; j++) {
            if (a.intersectsBox(boxes[j]!)) parent[find(i)] = find(j);
        }
    }
    const islands = new Set(boxes.map((_, i) => find(i))).size;
    if (islands > 1) issues.push(`disconnected floating parts (islands=${islands})`);
    for (const body of bundle.bodies) {
        for (const c of body.colliders) {
            if (c.shape.type === "trimesh") issues.push(`${body.nodeName}: forbidden trimesh collider`);
        }
    }
    return { triangles, minY: totalBox.min.y, islandCount: islands, issues };
}
