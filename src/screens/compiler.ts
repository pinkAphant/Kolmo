/**
 * `@pinkaphant/kolmo/screens` — Headless `[1, 1, 1]` SI procedural screen CAD compiler (v2).
 *
 * Pure `three` + `@khr3/core` + `src/cad/` module with zero React, DOM, Rapier, or frame-loop imports.
 * Compiles 12 faceted `[1, 1, 1]` SI display archetypes:
 *   `crt-tv | flat-monitor | arcade-cabinet | jumbotron | smart-phone | y2k-phone | toolgun-deck | car-headunit | appliance-vfd | led-marquee | fuel-totem | cash-register`
 *
 * Coordinate & Orientation Law:
 * - Asset root is always `+Y` up, `+Z` forward, `[1, 1, 1]` SI scale.
 * - `Socket_Screen` always defines local `+Z` outward from the glass toward the viewer, `+Y` text-up, `+X` text-right.
 * - Compound KHR colliders and KHR joints (`revolute` on `appliance-vfd` `door_fl`, `prismatic` on `cash-register` drawer)
 *   are authored directly into both `KhrAssetBundle` and exported `.glb`.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
    assertSceneIdentityWorldScale,
    ensureHeadlessFileReader,
    exportKhrGlb,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrColliderSpec,
    type KhrExportNodeSpec,
    type KhrImplicitShape,
    type KhrJointSpec,
    type KhrSocketPose,
} from "@khr3/core";
import {
    buildLoftedSolid,
    createCadMaterial,
    disposeMaterialResources,
    disposeObjectTree,
    extrudeProfile,
    finalizeGeometry,
    loftSections,
    makeChamferBox,
    makeLathe,
    makePlaneBasis3D,
    makeRing,
    makeTaperedStrut,
    roundedRectProfile,
    sanitizeMaterialsForGlbExport,
    sweepPipe,
    type PlaneBasis3D,
    type Vec2,
    type Vec3,
} from "../cad/index.ts";

import {
    attachScreenSocketNode,
    readScreenSocketSizeM,
    readScreenSocketTech,
    type ScreenDisplayTech,
    type ScreenSocketMetadata,
} from "./meta.ts";
export {
    attachScreenSocketNode,
    readScreenSocketSizeM,
    readScreenSocketTech,
    type ScreenDisplayTech,
    type ScreenSocketMetadata,
} from "./meta.ts";

export const SCREEN_ARCHETYPE_IDS = [
    "crt-tv",
    "flat-monitor",
    "arcade-cabinet",
    "jumbotron",
    "smart-phone",
    "y2k-phone",
    "toolgun-deck",
    "car-headunit",
    "appliance-vfd",
    "led-marquee",
    "fuel-totem",
    "cash-register",
] as const;

export type ScreenArchetypeId = (typeof SCREEN_ARCHETYPE_IDS)[number];

export interface CompileScreenOptions {
    /** Optional chassis hex color override (e.g. `0xcfd6e0` or `"#334155"`). */
    readonly bodyColor?: number | string;
    /** Optional trim/bezel hex color override. */
    readonly bezelColor?: number | string;
    /** Optional mass override in kg (defaults to realistic SI mass per archetype). */
    readonly massKg?: number;
    /** Optional kinematic flag (`default: true` for `"jumbotron"`, `"led-marquee"`, `"fuel-totem"`, `false` for all other archetypes). */
    readonly isKinematic?: boolean;
}

interface BuiltAperture {
    readonly bezelMesh: THREE.Mesh;
    readonly glassMesh: THREE.Mesh;
    readonly center: [number, number, number];
    readonly quaternion: [number, number, number, number];
    readonly screenSizeM: [number, number];
}

interface SecondaryBodyBuild {
    readonly group: THREE.Group;
    readonly massKg: number;
    readonly role: string;
    readonly colliders: Array<{ shape: KhrImplicitShape; pos: [number, number, number] }>;
    readonly exportJoint: NonNullable<KhrExportNodeSpec["joint"]>;
    readonly runtimeJoint: KhrJointSpec;
}

function toHexColor(c: number | string | undefined, fallback: number): number {
    if (typeof c === "number" && Number.isFinite(c)) return c;
    if (typeof c === "string" && c.trim().length > 0) return new THREE.Color(c).getHex();
    return fallback;
}

const SCREEN_CAD_OPTS = {
    snapToLattice: false,
    flatShading: true,
    forceBoxUVs: true,
    uvTileM: 0.55,
} as const;

function chamferPart(
    name: string,
    size: [number, number, number],
    pos: [number, number, number],
    mat: THREE.Material,
    bevelM?: number,
    rot?: [number, number, number],
): THREE.Mesh {
    const minDim = Math.min(size[0], size[1], size[2]);
    const b = bevelM ?? Math.min(0.008, Math.max(0.0004, minDim * 0.14));
    const geo = makeChamferBox(size, Math.min(b, minDim * 0.32), SCREEN_CAD_OPTS);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.position.set(pos[0], pos[1], pos[2]);
    if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
    mesh.scale.set(1, 1, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
}

function lathePart(
    name: string,
    profile: readonly Vec2[],
    sides: number,
    pos: [number, number, number],
    mat: THREE.Material,
    rot?: [number, number, number],
): THREE.Mesh {
    const geo = makeLathe(profile, sides, SCREEN_CAD_OPTS);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.position.set(pos[0], pos[1], pos[2]);
    if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
    mesh.scale.set(1, 1, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
}

function ringPart(
    name: string,
    outerRadius: number,
    innerRadius: number,
    depth: number,
    sides: number,
    pos: [number, number, number],
    mat: THREE.Material,
    rot?: [number, number, number],
): THREE.Mesh {
    const geo = makeRing(outerRadius, innerRadius, depth, sides, SCREEN_CAD_OPTS);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.position.set(pos[0], pos[1], pos[2]);
    if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
    mesh.scale.set(1, 1, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
}

function strutPart(
    name: string,
    start: Vec3,
    end: Vec3,
    startRadius: number,
    endRadius: number,
    sides: number,
    mat: THREE.Material,
): THREE.Mesh {
    const geo = makeTaperedStrut(start, end, startRadius, endRadius, sides, SCREEN_CAD_OPTS);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.scale.set(1, 1, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
}

function mergeStaticParts(name: string, parts: readonly THREE.Mesh[], mat: THREE.Material): THREE.Mesh {
    const baked: THREE.BufferGeometry[] = [];
    for (const part of parts) {
        part.updateMatrix();
        const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
        g.applyMatrix4(part.matrix);
        baked.push(g);
        part.geometry.dispose();
    }
    const merged = mergeGeometries(baked, false);
    for (const g of baked) g.dispose();
    if (!merged) throw new Error(`mergeStaticParts("${name}"): mergeGeometries failed`);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    mesh.scale.set(1, 1, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
}

function rectHole2D(cx: number, cy: number, width: number, height: number): Vec2[] {
    const hw = width * 0.5;
    const hh = height * 0.5;
    return [
        [cx - hw, cy - hh],
        [cx + hw, cy - hh],
        [cx + hw, cy + hh],
        [cx - hw, cy + hh],
    ];
}

function buildSlopedAperture(
    outerW: number,
    outerH: number,
    innerW: number,
    innerH: number,
    recessDepth: number,
    plane: PlaneBasis3D,
    bezelMat: THREE.Material,
    glassMat: THREE.Material,
): BuiltAperture {
    const ox = outerW * 0.5;
    const oy = outerH * 0.5;
    const ix = innerW * 0.5;
    const iy = innerH * 0.5;

    const toWorld = (u: number, v: number, w: number): Vec3 => [
        plane.origin[0] + plane.uAxis[0] * u + plane.vAxis[0] * v + plane.normal[0] * w,
        plane.origin[1] + plane.uAxis[1] * u + plane.vAxis[1] * v + plane.normal[1] * w,
        plane.origin[2] + plane.uAxis[2] * u + plane.vAxis[2] * v + plane.normal[2] * w,
    ];

    const O0 = toWorld(-ox, -oy, 0);
    const O1 = toWorld(ox, -oy, 0);
    const O2 = toWorld(ox, oy, 0);
    const O3 = toWorld(-ox, oy, 0);

    const I0 = toWorld(-ix, -iy, -recessDepth);
    const I1 = toWorld(ix, -iy, -recessDepth);
    const I2 = toWorld(ix, iy, -recessDepth);
    const I3 = toWorld(-ix, iy, -recessDepth);

    const quads: readonly [Vec3, Vec3, Vec3, Vec3][] = [
        [O0, O1, I1, I0],
        [O1, O2, I2, I1],
        [O2, O3, I3, I2],
        [O3, O0, I0, I3],
    ];

    const bPos: number[] = [];
    for (const [a, b, c, d] of quads) {
        bPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        bPos.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    }
    const bezelRaw = new THREE.BufferGeometry();
    bezelRaw.setAttribute("position", new THREE.Float32BufferAttribute(bPos, 3));
    const bezelMesh = new THREE.Mesh(finalizeGeometry(bezelRaw, { flatShading: true, forceBoxUVs: true }), bezelMat);
    bezelMesh.name = "ScreenBezel";

    const gPos: number[] = [
        I0[0], I0[1], I0[2], I1[0], I1[1], I1[2], I2[0], I2[1], I2[2],
        I0[0], I0[1], I0[2], I2[0], I2[1], I2[2], I3[0], I3[1], I3[2],
    ];
    const glassRaw = new THREE.BufferGeometry();
    glassRaw.setAttribute("position", new THREE.Float32BufferAttribute(gPos, 3));
    const glassMesh = new THREE.Mesh(finalizeGeometry(glassRaw, { flatShading: true, forceBoxUVs: true }), glassMat);
    glassMesh.name = "ScreenGlass";

    const xAxis = new THREE.Vector3(plane.uAxis[0], plane.uAxis[1], plane.uAxis[2]).normalize();
    const yAxis = new THREE.Vector3(plane.vAxis[0], plane.vAxis[1], plane.vAxis[2]).normalize();
    const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
    yAxis.crossVectors(zAxis, xAxis).normalize();
    const rotMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const quat = new THREE.Quaternion().setFromRotationMatrix(rotMat);

    const center = toWorld(0, 0, -recessDepth);
    return {
        bezelMesh,
        glassMesh,
        center: [
            Math.round(center[0] * 10000) / 10000,
            Math.round(center[1] * 10000) / 10000,
            Math.round(center[2] * 10000) / 10000,
        ],
        quaternion: [
            Math.round(quat.x * 100000) / 100000,
            Math.round(quat.y * 100000) / 100000,
            Math.round(quat.z * 100000) / 100000,
            Math.round(quat.w * 100000) / 100000,
        ],
        screenSizeM: [
            Math.round(innerW * 10000) / 10000,
            Math.round(innerH * 10000) / 10000,
        ],
    };
}

function buildBodySpecFromGroup(
    group: THREE.Group,
    massKg: number,
    isKinematic: boolean,
    colliderSpecs: Array<{ shape: KhrImplicitShape; pos: [number, number, number] }>,
    role: string,
    joint: KhrJointSpec | null,
): KhrBodySpec {
    const colliders: KhrColliderSpec[] = colliderSpecs.map((cs) => ({
        shape: cs.shape,
        localPosition: cs.pos,
        localQuaternion: [0, 0, 0, 1],
        friction: 0.65,
        restitution: 0.08,
    }));

    return {
        nodeName: group.name,
        object: group,
        isKinematic,
        hasExplicitMotion: true,
        hasExplicitCom: false,
        hasExplicitInertia: false,
        hasExplicitInertiaOrientation: false,
        mass: massKg,
        centerOfMass: [0, 0, 0],
        inertiaDiagonal: [0, 0, 0],
        inertiaOrientation: [0, 0, 0, 1],
        linearVelocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        gravityFactor: 1,
        localPosition: [group.position.x, group.position.y, group.position.z],
        localQuaternion: [group.quaternion.x, group.quaternion.y, group.quaternion.z, group.quaternion.w],
        colliders,
        joint,
        role,
    };
}

const exportJointByNode = new WeakMap<THREE.Object3D, NonNullable<KhrExportNodeSpec["joint"]>>();

/**
 * Compiles any of the 12 `[1, 1, 1]` SI procedural screen archetypes into a live `KhrAssetBundle`
 * with compound KHR colliders, KHR joints where specified, and canonical `Socket_Screen` metadata.
 */
export function compileScreenBundle(
    archetype: ScreenArchetypeId = "crt-tv",
    options?: CompileScreenOptions,
): KhrAssetBundle {
    if (!(SCREEN_ARCHETYPE_IDS as readonly string[]).includes(archetype)) {
        throw new RangeError(
            `Unknown screen archetype: "${String(archetype)}" (expected one of: ${SCREEN_ARCHETYPE_IDS.join(", ")})`,
        );
    }
    const root = new THREE.Group();
    root.name = `Screen_${archetype}`;

    const bodyGroup = new THREE.Group();
    bodyGroup.name = `Screen_${archetype}_Body`;
    root.add(bodyGroup);

    const chassisMat = createCadMaterial("ScreenChassis", toHexColor(options?.bodyColor, 0x262b36), {
        roughness: 0.58,
        metalness: 0.22,
    });
    const bezelMat = createCadMaterial("ScreenBezelMat", toHexColor(options?.bezelColor, 0x151820), {
        roughness: 0.44,
        metalness: 0.28,
    });
    const metalMat = createCadMaterial("ScreenMetal", 0x64748b, { roughness: 0.34, metalness: 0.78 });
    const accentMat = createCadMaterial("ScreenAccent", 0x38bdf8, {
        roughness: 0.32,
        metalness: 0.15,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.35,
    });
    const glassMat = createCadMaterial("ScreenGlassMat", 0x06090f, {
        roughness: 0.14,
        metalness: 0.12,
    });

    const sockets: Record<string, [number, number, number]> = {};
    const socketPoses: Record<string, KhrSocketPose> = {};
    const colliderSpecs: Array<{ shape: KhrImplicitShape; pos: [number, number, number] }> = [];
    const secondaryBodies: SecondaryBodyBuild[] = [];

    let defaultMassKg = 12;
    let defaultKinematic = false;

    const stampNamedScreen = (
        ap: BuiltAperture,
        name: string,
        tech: ScreenDisplayTech,
        parent: THREE.Object3D = bodyGroup,
    ): void => {
        const stamped = attachScreenSocketNode(parent, ap.center, ap.quaternion, ap.screenSizeM, name, tech);
        sockets[name] = [...stamped.pose.position];
        socketPoses[name] = stamped.pose;
    };

    const stampAuxiliarySocket = (
        name: string,
        pos: [number, number, number],
        quat: [number, number, number, number] = [0, 0, 0, 1],
        extraUserData: Record<string, unknown> = {},
    ): void => {
        const node = new THREE.Object3D();
        node.name = name;
        node.position.set(pos[0], pos[1], pos[2]);
        node.quaternion.set(quat[0], quat[1], quat[2], quat[3]).normalize();
        node.scale.set(1, 1, 1);
        node.userData = { socketId: name, ...extraUserData };
        bodyGroup.add(node);
        sockets[name] = [pos[0], pos[1], pos[2]];
        socketPoses[name] = {
            name,
            parentPartName: bodyGroup.name || null,
            position: [pos[0], pos[1], pos[2]],
            quaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
        };
    };

    if (archetype === "crt-tv") {
        defaultMassKg = 34;
        const w = 0.680;
        const h = 0.540;
        const frontD = 0.220;
        const footH = 0.022;
        const screenW = 0.480;
        const screenH = 0.360;
        const outerApW = 0.516;
        const outerApH = 0.396;
        const screenCy = footH + 0.292;

        // 4 lathe rubber cabinet feet
        const footProfile: Vec2[] = [[0, 0], [0.028, 0], [0.032, footH * 0.55], [0.026, footH], [0, footH]];
        for (const fx of [-0.25, 0.25]) {
            for (const fz of [-0.07, 0.09]) {
                bodyGroup.add(lathePart(`Foot_${fx}_${fz}`, footProfile, 10, [fx, 0, fz], bezelMat));
            }
        }

        // Front fascia: rounded-rect extrusion with inner screen aperture cutout
        const fasciaOuter = roundedRectProfile(w, h, 0.012, [0, 0], 3);
        const apOffY = screenCy - (footH + h * 0.5);
        const fasciaHole = rectHole2D(0, apOffY, outerApW, outerApH);
        bodyGroup.add(
            extrudeProfile(
                "CRTFrontFascia",
                fasciaOuter,
                [fasciaHole],
                makePlaneBasis3D([0, footH + h * 0.5, 0.220], [1, 0, 0], [0, 1, 0]),
                0.065,
                chassisMat,
                { offsetMode: "inward" },
            ),
        );

        // 5-rib vertical chamfered speaker wing grilles flanking the aperture (merged into one draw call)
        const speakerRibs: THREE.Mesh[] = [];
        for (const side of [-1, 1]) {
            for (let r = 0; r < 5; r++) {
                const gx = side * (outerApW * 0.5 + 0.018 + r * 0.011);
                speakerRibs.push(
                    chamferPart(`SpeakerRib_${side}_${r}`, [0.005, 0.28, 0.010], [gx, screenCy, 0.221], bezelMat, 0.0012),
                );
            }
        }
        bodyGroup.add(mergeStaticParts("SpeakerRibs", speakerRibs, bezelMat));

        // Sloped inner bezel throat (-16 mm recess) + recessed CRT glass
        const screenPlane = makePlaneBasis3D([0, screenCy, 0.220], [1, 0, 0], [0, 1, 0]);
        const builtScreen = buildSlopedAperture(outerApW, outerApH, screenW, screenH, 0.016, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "rgb-crt");

        // Multi-tier 3-station rear yoke & cathode bell
        bodyGroup.add(
            loftSections(
                "CRTMidCabinet",
                { z: -0.020, yBot: footH + 0.015, yTop: footH + h - 0.018, halfWBot: w * 0.46, halfWTop: w * 0.46 },
                { z: 0.155, yBot: footH + 0.004, yTop: footH + h - 0.004, halfWBot: w * 0.495, halfWTop: w * 0.495 },
                chassisMat,
            ),
        );
        bodyGroup.add(
            loftSections(
                "CRTRearYoke",
                { z: -0.140, yBot: footH + 0.085, yTop: footH + h - 0.085, halfWBot: w * 0.29, halfWTop: w * 0.29 },
                { z: -0.020, yBot: footH + 0.015, yTop: footH + h - 0.018, halfWBot: w * 0.46, halfWTop: w * 0.46 },
                chassisMat,
            ),
        );
        bodyGroup.add(
            loftSections(
                "CRTCathodeBell",
                { z: -0.250, yBot: footH + 0.165, yTop: footH + h - 0.165, halfWBot: 0.095, halfWTop: 0.095 },
                { z: -0.140, yBot: footH + 0.085, yTop: footH + h - 0.085, halfWBot: w * 0.29, halfWTop: w * 0.29 },
                bezelMat,
            ),
        );
        // Cylindrical anode neck cap (lathe rotated along -Z)
        const neckProfile: Vec2[] = [[0, 0], [0.056, 0], [0.056, 0.032], [0.044, 0.042], [0, 0.042]];
        bodyGroup.add(
            lathePart("CRTAnodeNeck", neckProfile, 12, [0, footH + h * 0.5, -0.250], bezelMat, [-Math.PI * 0.5, 0, 0]),
        );

        // Lower chin A/V recess with 3 lathe-turned RCA jacks (Yellow / White / Red) + power rocker + amber LED
        const rcaColors = [0xfacc15, 0xf8fafc, 0xef4444];
        const rcaProfile: Vec2[] = [[0, 0], [0.007, 0], [0.007, 0.008], [0.0045, 0.011], [0, 0.011]];
        for (let i = 0; i < 3; i++) {
            const rcaMat = createCadMaterial(`RCA_${i}`, rcaColors[i]!, { roughness: 0.35, metalness: 0.4 });
            bodyGroup.add(
                lathePart(`RCAJack_${i}`, rcaProfile, 10, [-0.21 + i * 0.026, footH + 0.042, 0.218], rcaMat, [Math.PI * 0.5, 0, 0]),
            );
        }
        bodyGroup.add(chamferPart("PowerRocker", [0.026, 0.018, 0.012], [0.19, footH + 0.042, 0.221], metalMat, 0.002));
        const amberMat = createCadMaterial("AmberLed", 0xf59e0b, { roughness: 0.2, emissive: 0xf59e0b, emissiveIntensity: 0.9 });
        bodyGroup.add(lathePart("StandbyLed", [[0, 0], [0.005, 0], [0.005, 0.004], [0.003, 0.007], [0, 0.007]], 8, [0.23, footH + 0.042, 0.220], amberMat, [Math.PI * 0.5, 0, 0]));

        // 4-point swept AC power cord resting on y = 0
        bodyGroup.add(
            sweepPipe(
                "ACPowerCord",
                [
                    [-0.08, footH + 0.14, -0.22],
                    [-0.14, 0.04, -0.28],
                    [-0.22, 0.005, -0.34],
                    [-0.06, 0.005, -0.39],
                ],
                0.0045,
                bezelMat,
                { tubularSegments: 14, radialSegments: 6 },
            ),
        );

        colliderSpecs.push(
            { shape: { type: "box", size: [w, h, frontD] }, pos: [0, footH + h * 0.5, 0.11] },
            { shape: { type: "box", size: [w * 0.58, h * 0.66, 0.25] }, pos: [0, footH + h * 0.5, -0.125] },
        );
    } else if (archetype === "flat-monitor") {
        defaultMassKg = 5.4;
        const panelW = 0.626;
        const panelH = 0.362;
        const panelD = 0.026;
        const standBaseH = 0.012;
        const neckH = 0.155;
        const panelCy = standBaseH + neckH + panelH * 0.5 - 0.08;

        // Chamfered die-cast trapezoid foot in XZ
        const footPoly: Vec2[] = [
            [-0.145, 0.085],
            [0.145, 0.085],
            [0.110, -0.095],
            [-0.110, -0.095],
        ];
        bodyGroup.add(
            extrudeProfile(
                "StandBase",
                footPoly,
                [],
                makePlaneBasis3D([0, 0, 0], [1, 0, 0], [0, 0, -1]),
                standBaseH,
                metalMat,
                { offsetMode: "outward", cornerRadiusM: 0.010, cornerSegs: 2 },
            ),
        );

        // 12° canted aluminum spine column with cable-routing pass-through slot
        const spinePlane = makePlaneBasis3D([0, standBaseH, -0.068], [1, 0, 0], [0, Math.cos(0.21), Math.sin(0.21)]);
        const spineOuter: Vec2[] = [[-0.032, 0], [0.032, 0], [0.026, neckH + 0.06], [-0.026, neckH + 0.06]];
        const cableHole: Vec2[] = [[-0.011, 0.035], [0.011, 0.035], [0.011, 0.095], [-0.011, 0.095]];
        bodyGroup.add(
            extrudeProfile("StandSpine", spineOuter, [cableHole], spinePlane, 0.022, metalMat, {
                offsetMode: "centered",
                cornerRadiusM: 0.004,
            }),
        );

        // 100 × 100 mm VESA rear boss + chamfered panel housing
        bodyGroup.add(chamferPart("VesaBoss", [0.100, 0.100, 0.018], [0, panelCy, -0.020], bezelMat, 0.003));
        bodyGroup.add(chamferPart("MonitorBack", [panelW, panelH, panelD], [0, panelCy, 0], chassisMat, 0.005));

        // 8 mm micro-bezel cutout frame (3 mm panel recess)
        const bezelOuter = roundedRectProfile(panelW, panelH, 0.006, [0, 0], 2);
        const bezelHole: Vec2[] = [
            [-0.299, -0.168],
            [0.299, -0.168],
            [0.299, 0.168],
            [-0.299, 0.168],
        ];
        bodyGroup.add(
            extrudeProfile(
                "MicroBezelFrame",
                bezelOuter,
                [bezelHole],
                makePlaneBasis3D([0, panelCy, panelD * 0.5], [1, 0, 0], [0, 1, 0]),
                0.005,
                bezelMat,
                { offsetMode: "outward" },
            ),
        );

        // Under-chin OSD jog nib + cyan power pip
        bodyGroup.add(lathePart("OsdJogNib", [[0, 0], [0.004, 0], [0.0035, 0.006], [0, 0.006]], 8, [0.22, panelCy - panelH * 0.5 - 0.006, 0.002], metalMat));
        bodyGroup.add(chamferPart("PowerPip", [0.010, 0.004, 0.004], [0.26, panelCy - panelH * 0.5 + 0.006, panelD * 0.5 + 0.005], accentMat, 0.001));

        const screenPlane = makePlaneBasis3D([0, panelCy, panelD * 0.5 + 0.005], [1, 0, 0], [0, 1, 0]);
        const builtScreen = buildSlopedAperture(0.610, 0.348, 0.598, 0.336, 0.004, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "rgb-lcd");

        colliderSpecs.push(
            { shape: { type: "box", size: [panelW, panelH, panelD + 0.01] }, pos: [0, panelCy, 0] },
            { shape: { type: "box", size: [0.29, standBaseH + neckH, 0.19] }, pos: [0, (standBaseH + neckH) * 0.5, -0.01] },
        );
    } else if (archetype === "arcade-cabinet") {
        defaultMassKg = 115;
        const cabW = 0.680;
        const cabH = 1.840;
        const cabD = 0.780;

        // CNC cabinet side profile with kickplate recess -> angled control shelf -> recessed CRT bay -> marquee hood
        const sideProfile: Vec2[] = [
            [-0.39, 0.0],
            [0.31, 0.0],
            [0.31, 0.10],
            [0.35, 0.12],
            [0.35, 0.86],
            [0.43, 0.95],
            [0.24, 1.03],
            [0.10, 1.50],
            [0.38, 1.60],
            [0.38, cabH],
            [-0.39, cabH],
        ];
        const sidePlane = makePlaneBasis3D([0, 0, 0], [0, 0, 1], [0, 1, 0]);
        bodyGroup.add(
            extrudeProfile("ArcadeBody", sideProfile, [], sidePlane, cabW, chassisMat, { offsetMode: "centered" }),
        );

        // T-molding perimeter lip on left/right cheeks
        for (const sx of [-cabW * 0.5 - 0.003, cabW * 0.5 + 0.003]) {
            bodyGroup.add(
                sweepPipe(
                    `TMolding_${sx > 0 ? "R" : "L"}`,
                    [
                        [sx, 0.02, 0.31],
                        [sx, 0.86, 0.35],
                        [sx, 0.95, 0.43],
                        [sx, 1.03, 0.24],
                        [sx, 1.50, 0.10],
                        [sx, 1.60, 0.38],
                        [sx, cabH - 0.01, 0.38],
                    ],
                    0.006,
                    accentMat,
                    { tubularSegments: 18, radialSegments: 6 },
                ),
            );
        }

        // Stamped dual-slot coin door with reject buttons
        bodyGroup.add(chamferPart("CoinDoorPlate", [0.28, 0.34, 0.016], [0, 0.52, 0.355], bezelMat, 0.004));
        for (const cx of [-0.065, 0.065]) {
            bodyGroup.add(chamferPart(`CoinSlot_${cx > 0 ? "R" : "L"}`, [0.055, 0.095, 0.012], [cx, 0.58, 0.366], metalMat, 0.002));
            bodyGroup.add(chamferPart(`RejectBtn_${cx > 0 ? "R" : "L"}`, [0.024, 0.028, 0.010], [cx, 0.59, 0.374], accentMat, 0.002));
        }

        // Angled control-panel deck + 2 lathe ball-top joysticks + 2×6 concave arcade plungers
        bodyGroup.add(chamferPart("ControlDeck", [cabW - 0.04, 0.036, 0.23], [0, 0.975, 0.32], bezelMat, 0.005, [0.14, 0, 0]));
        const stickProfile: Vec2[] = [
            [0, 0], [0.024, 0], [0.022, 0.006], [0.006, 0.008], [0.006, 0.052],
            [0.012, 0.058], [0.018, 0.068], [0.018, 0.078], [0.012, 0.086], [0, 0.090],
        ];
        const plungerProfile: Vec2[] = [
            [0, 0], [0.015, 0], [0.015, 0.008], [0.012, 0.013], [0.009, 0.011], [0, 0.010],
        ];
        const accentPlungers: THREE.Mesh[] = [];
        const metalPlungers: THREE.Mesh[] = [];
        for (const [pIdx, baseX] of [[-0.22], [0.06]].entries()) {
            const jx = baseX[0]!;
            bodyGroup.add(lathePart(`Joystick_P${pIdx + 1}`, stickProfile, 12, [jx, 0.992, 0.325], accentMat));
            for (let row = 0; row < 2; row++) {
                for (let col = 0; col < 3; col++) {
                    const mat = col === 0 ? accentMat : metalMat;
                    const pMesh = lathePart(
                        `Plunger_P${pIdx + 1}_${row}_${col}`,
                        plungerProfile,
                        10,
                        [jx + 0.065 + col * 0.036, 0.992 + (1 - row) * 0.004, 0.295 + row * 0.036],
                        mat,
                    );
                    if (col === 0) accentPlungers.push(pMesh);
                    else metalPlungers.push(pMesh);
                }
            }
        }
        bodyGroup.add(
            mergeStaticParts("Plungers_Accent", accentPlungers, accentMat),
            mergeStaticParts("Plungers_Metal", metalPlungers, metalMat),
        );

        // Primary CRT screen seated strictly proud of the exact ArcadeBody bay slope ([0.24, 1.03] -> [0.10, 1.50])
        // with a solid surround bezel shroud sealing back to the cabinet face.
        const bayDz = -0.14;
        const bayDy = 0.47;
        const bayLen = Math.hypot(bayDz, bayDy);
        const bayVy = bayDy / bayLen;
        const bayVz = bayDz / bayLen;
        const bayNy = -bayVz; // outward normal Y = +0.14 / bayLen
        const bayNz = bayVy;  // outward normal Z = +0.47 / bayLen
        const crtRecess = 0.022;
        const crtProud = crtRecess + 0.004;
        const bayMidY = 1.265;
        const bayMidZ = 0.170;
        const screenPlane = makePlaneBasis3D(
            [0, bayMidY + bayNy * crtProud, bayMidZ + bayNz * crtProud],
            [1, 0, 0],
            [0, bayVy, bayVz],
        );
        bodyGroup.add(
            extrudeProfile(
                "CrtBezelShroud",
                roundedRectProfile(0.584, 0.448, 0.012, [0, 0], 2),
                [rectHole2D(0, 0, 0.560, 0.425)],
                screenPlane,
                crtProud + 0.002,
                bezelMat,
                { offsetMode: "inward" },
            ),
        );
        const builtScreen = buildSlopedAperture(0.560, 0.425, 0.460, 0.345, crtRecess, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "rgb-crt");

        // Secondary backlit top marquee canopy (`Socket_Screen_1`) proud of ArcadeBody front face (z = 0.380)
        const mqRecess = 0.010;
        const mqProudZ = 0.380 + mqRecess + 0.003;
        const marqueePlane = makePlaneBasis3D([0, 1.715, mqProudZ], [1, 0, 0], [0, 1, 0]);
        bodyGroup.add(
            extrudeProfile(
                "MarqueeBezelCollar",
                roundedRectProfile(0.660, 0.186, 0.008, [0, 0], 2),
                [rectHole2D(0, 0, 0.640, 0.170)],
                marqueePlane,
                mqRecess + 0.005,
                bezelMat,
                { offsetMode: "inward" },
            ),
        );
        const builtMarquee = buildSlopedAperture(0.640, 0.170, 0.600, 0.130, mqRecess, marqueePlane, bezelMat, glassMat);
        builtMarquee.bezelMesh.name = "MarqueeBezel";
        builtMarquee.glassMesh.name = "MarqueeGlass";
        bodyGroup.add(builtMarquee.bezelMesh, builtMarquee.glassMesh);
        stampNamedScreen(builtMarquee, "Socket_Screen_1", "rgb-lcd");

        colliderSpecs.push(
            { shape: { type: "box", size: [cabW, 1.00, cabD] }, pos: [0, 0.50, 0.01] },
            { shape: { type: "box", size: [cabW, 0.84, 0.70] }, pos: [0, 1.42, -0.04] },
        );
    } else if (archetype === "jumbotron") {
        defaultMassKg = 4200;
        defaultKinematic = true;
        const wallW = 9.600;
        const wallH = 5.400;
        const wallD = 1.10;
        const pylonH = 5.10;
        const screenCy = pylonH + wallH * 0.5 + 0.18;

        // Twin concrete ballast footings + triangulated box-truss steel pylons
        const concreteMat = createCadMaterial("ConcreteBallast", 0x94a3b8, { roughness: 0.88, metalness: 0.05 });
        for (const px of [-3.4, 3.4]) {
            bodyGroup.add(chamferPart(`BallastFooting_${px > 0 ? "R" : "L"}`, [1.50, 0.65, 1.80], [px, 0.325, -0.25], concreteMat, 0.06));
            const corners: Array<[number, number]> = [[-0.45, -0.55], [0.45, -0.55], [0.45, 0.15], [-0.45, 0.15]];
            for (const [cx, cz] of corners) {
                bodyGroup.add(strutPart(`PylonChord_${px}_${cx}_${cz}`, [px + cx, 0.65, cz], [px + cx, pylonH + 0.25, cz], 0.065, 0.065, 8, metalMat));
            }
            // Cross-bracing bays
            for (let b = 0; b < 4; b++) {
                const y0 = 0.65 + b * 1.1;
                const y1 = y0 + 1.1;
                bodyGroup.add(strutPart(`BraceF_${px}_${b}`, [px - 0.45, y0, 0.15], [px + 0.45, y1, 0.15], 0.032, 0.032, 6, metalMat));
                bodyGroup.add(strutPart(`BraceB_${px}_${b}`, [px + 0.45, y0, -0.55], [px - 0.45, y1, -0.55], 0.032, 0.032, 6, metalMat));
                bodyGroup.add(strutPart(`BraceS_${px}_${b}`, [px - 0.45, y0, -0.55], [px - 0.45, y1, 0.15], 0.032, 0.032, 6, metalMat));
            }
        }

        // Main LED cabinet rear housing (front face at z = +0.35) + open-aperture front fascia (z = +0.35..+0.45)
        const fasciaDepth = 0.10;
        const frontZ = wallD * 0.5 - 0.10;
        const backDepth = wallD - fasciaDepth;
        bodyGroup.add(
            chamferPart("JumbotronCabinet", [wallW + 0.48, wallH + 0.48, backDepth], [0, screenCy, frontZ - fasciaDepth - backDepth * 0.5], chassisMat, 0.05),
        );
        bodyGroup.add(
            extrudeProfile(
                "JumbotronFrontFascia",
                roundedRectProfile(wallW + 0.48, wallH + 0.48, 0.05, [0, 0], 2),
                [rectHole2D(0, 0, wallW + 0.32, wallH + 0.32)],
                makePlaneBasis3D([0, screenCy, frontZ], [1, 0, 0], [0, 1, 0]),
                fasciaDepth,
                chassisMat,
                { offsetMode: "inward" },
            ),
        );
        const visorProfile: Vec2[] = [[0, 0], [0.38, -0.06], [0.38, -0.12], [0, -0.08]];
        bodyGroup.add(
            extrudeProfile(
                "RainHoodVisor",
                visorProfile,
                [],
                makePlaneBasis3D([0, screenCy + wallH * 0.5 + 0.24, frontZ], [0, 0, 1], [0, 1, 0]),
                wallW + 0.54,
                bezelMat,
                { offsetMode: "centered" },
            ),
        );

        // Louvered line-array PA speaker wings angled 8° downward
        for (const side of [-1, 1]) {
            const wx = side * (wallW * 0.5 + 0.78);
            bodyGroup.add(chamferPart(`PAWing_${side}`, [0.95, 3.60, 0.72], [wx, screenCy, -0.02], bezelMat, 0.04, [0.14, 0, 0]));
            for (let l = 0; l < 6; l++) {
                bodyGroup.add(chamferPart(`PALouver_${side}_${l}`, [0.78, 0.14, 0.08], [wx, screenCy - 1.3 + l * 0.52, 0.34], metalMat, 0.015, [0.22, 0, 0]));
            }
        }

        // Rear catwalk maintenance grate + handrail
        const catY = pylonH + 0.15;
        bodyGroup.add(chamferPart("CatwalkGrate", [wallW + 0.4, 0.10, 0.85], [0, catY, -1.05], metalMat, 0.015));
        bodyGroup.add(
            sweepPipe(
                "CatwalkHandrail",
                [
                    [-wallW * 0.5, catY + 0.05, -1.42],
                    [-wallW * 0.5, catY + 1.05, -1.42],
                    [wallW * 0.5, catY + 1.05, -1.42],
                    [wallW * 0.5, catY + 0.05, -1.42],
                ],
                0.025,
                metalMat,
                { tubularSegments: 16, radialSegments: 6 },
            ),
        );

        // 80 mm recessed anti-glare LED matrix cavity
        const screenPlane = makePlaneBasis3D([0, screenCy, wallD * 0.5 - 0.10], [1, 0, 0], [0, 1, 0]);
        const builtScreen = buildSlopedAperture(wallW + 0.32, wallH + 0.32, wallW, wallH, 0.080, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "led-marquee");

        colliderSpecs.push(
            { shape: { type: "box", size: [wallW + 2.2, wallH + 0.5, wallD + 0.6] }, pos: [0, screenCy, -0.10] },
            { shape: { type: "box", size: [1.5, pylonH, 1.8] }, pos: [-3.4, pylonH * 0.5, -0.25] },
            { shape: { type: "box", size: [1.5, pylonH, 1.8] }, pos: [3.4, pylonH * 0.5, -0.25] },
        );
    } else if (archetype === "smart-phone") {
        defaultMassKg = 0.21;
        const w = 0.076;
        const h = 0.156;
        const d = 0.0095;
        const phoneProfile = roundedRectProfile(w, h, 0.0065, [0, 0], 3);
        const phonePlane = makePlaneBasis3D([0, h * 0.5, 0], [1, 0, 0], [0, 1, 0]);
        bodyGroup.add(
            extrudeProfile("SmartPhoneBody", phoneProfile, [], phonePlane, d, chassisMat, { offsetMode: "centered" }),
        );
        // Machined rear camera plateau (rounded square) + 2 lathe sapphire lens rings
        const camPlateau = roundedRectProfile(0.029, 0.029, 0.006, [0, 0], 2);
        bodyGroup.add(
            extrudeProfile(
                "CameraPlateau",
                camPlateau,
                [],
                makePlaneBasis3D([-0.017, h - 0.025, -d * 0.5], [1, 0, 0], [0, 1, 0]),
                0.0024,
                metalMat,
                { offsetMode: "inward" },
            ),
        );
        for (const [idx, ly] of [h - 0.018, h - 0.032].entries()) {
            bodyGroup.add(ringPart(`SapphireLens_${idx}`, 0.0058, 0.0038, 0.0022, 14, [-0.023, ly, -d * 0.5 - 0.0032], metalMat));
            bodyGroup.add(lathePart(`LensGlass_${idx}`, [[0, 0], [0.0038, 0], [0.0038, 0.0012], [0, 0.0014]], 10, [-0.023, ly, -d * 0.5 - 0.0028], glassMat, [-Math.PI * 0.5, 0, 0]));
        }
        // Chamfered USB-C bottom port surround + tactile side power & volume keys
        bodyGroup.add(chamferPart("UsbCPortRim", [0.011, 0.0025, 0.004], [0, 0.0012, 0], bezelMat, 0.0005));
        bodyGroup.add(chamferPart("SidePowerBtn", [0.0022, 0.016, 0.003], [w * 0.5 + 0.0008, h * 0.62, 0], metalMat, 0.0005));
        bodyGroup.add(chamferPart("VolumeUpBtn", [0.0022, 0.013, 0.003], [-w * 0.5 - 0.0008, h * 0.70, 0], metalMat, 0.0005));
        bodyGroup.add(chamferPart("VolumeDnBtn", [0.0022, 0.013, 0.003], [-w * 0.5 - 0.0008, h * 0.58, 0], metalMat, 0.0005));

        // Raised micro-bezel surround proud of SmartPhoneBody with strictly nested rounded aperture cutout
        const phoneBezelLipD = 0.0020;
        const phoneScreenHole = roundedRectProfile(w - 0.005, h - 0.006, 0.004, [0, 0], 3);
        bodyGroup.add(
            extrudeProfile(
                "SmartPhoneBezelLip",
                phoneProfile,
                [phoneScreenHole],
                makePlaneBasis3D([0, h * 0.5, d * 0.5], [1, 0, 0], [0, 1, 0]),
                phoneBezelLipD,
                bezelMat,
                { offsetMode: "outward" },
            ),
        );
        const screenPlane = makePlaneBasis3D([0, h * 0.5, d * 0.5 + phoneBezelLipD], [1, 0, 0], [0, 1, 0]);
        const builtScreen = buildSlopedAperture(w - 0.006, h - 0.008, 0.068, 0.142, 0.0008, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "rgb-lcd");

        // Handheld phone grip yawed π around +Y so screen (+Z) faces the holder
        stampAuxiliarySocket("Socket_Hand_R", [0, h * 0.36, -d * 0.5 - 0.008], [0, 1, 0, 0]);

        colliderSpecs.push({ shape: { type: "box", size: [w, h, d] }, pos: [0, h * 0.5, 0] });
    } else if (archetype === "y2k-phone") {
        defaultMassKg = 0.135;
        const w = 0.048;
        const h = 0.118;
        const d = 0.022;

        // Tapered ergonomic hourglass shell via multi-station buildLoftedSolid
        const yStations: Array<{ y: number; rx: number; rz: number }> = [
            { y: 0.0, rx: 0.018, rz: 0.008 },
            { y: 0.018, rx: 0.023, rz: 0.011 },
            { y: 0.056, rx: 0.021, rz: 0.011 }, // Ergonomic waist pinch
            { y: 0.096, rx: 0.024, rz: 0.011 },
            { y: h, rx: 0.019, rz: 0.0085 },
        ];
        const rings: Vec3[][] = yStations.map(({ y, rx, rz }) => {
            const prof = roundedRectProfile(rx * 2, rz * 2, Math.min(rx, rz) * 0.45, [0, 0], 2);
            return prof.map(([px, pz]) => [px, y, pz] as Vec3);
        });
        const shellMesh = new THREE.Mesh(
            buildLoftedSolid(rings, SCREEN_CAD_OPTS),
            chassisMat,
        );
        shellMesh.name = "Y2kHourglassShell";
        shellMesh.castShadow = true;
        shellMesh.receiveShadow = true;
        bodyGroup.add(shellMesh);

        // Stubby top helical antenna (lathe)
        const antProfile: Vec2[] = [
            [0, 0], [0.0048, 0], [0.0044, 0.008], [0.0036, 0.020], [0.0044, 0.024], [0.0032, 0.027], [0, 0.027],
        ];
        bodyGroup.add(lathePart("HelicalAntenna", antProfile, 10, [0.014, h - 0.003, -0.002], bezelMat));

        // Curved silver earpiece bezel with 3 earpiece slots
        bodyGroup.add(chamferPart("EarpieceBezel", [0.026, 0.010, 0.003], [0, h - 0.011, d * 0.5 - 0.001], metalMat, 0.001));
        for (const ex of [-0.006, 0, 0.006]) {
            bodyGroup.add(chamferPart(`EarSlot_${ex}`, [0.003, 0.003, 0.002], [ex, h - 0.011, d * 0.5 + 0.0005], bezelMat, 0.0004));
        }

        // Navi / C rocker buttons + proud 3×4 chamfered numeric keypad (merged into one draw call)
        bodyGroup.add(chamferPart("NaviRocker", [0.018, 0.007, 0.0025], [0, 0.060, d * 0.5 + 0.0006], metalMat, 0.0007));
        bodyGroup.add(chamferPart("ClearKey", [0.009, 0.005, 0.0022], [-0.014, 0.060, d * 0.5 + 0.0005], accentMat, 0.0006));
        const y2kKeys: THREE.Mesh[] = [];
        for (let row = 0; row < 4; row++) {
            for (let col = 0; col < 3; col++) {
                y2kKeys.push(
                    chamferPart(
                        `Key_${row}_${col}`,
                        [0.010, 0.0065, 0.0025],
                        [(col - 1) * 0.013, 0.014 + row * 0.0105, d * 0.5 + 0.0006],
                        metalMat,
                        0.0007,
                    ),
                );
            }
        }
        bodyGroup.add(mergeStaticParts("NumericKeypad", y2kKeys, metalMat));

        // Raised mono-LCD bezel surround proud of Y2kHourglassShell (+1.2 mm exterior glass clearance)
        const y2kRecess = 0.0018;
        const y2kFrontZ = d * 0.5 + y2kRecess + 0.0012;
        const screenPlane = makePlaneBasis3D([0, 0.084, y2kFrontZ], [1, 0, 0], [0, 1, 0]);
        bodyGroup.add(
            extrudeProfile(
                "Y2kScreenBezelSurround",
                roundedRectProfile(0.044, 0.036, 0.004, [0, 0], 2),
                [rectHole2D(0, 0, 0.040, 0.032)],
                screenPlane,
                y2kRecess + 0.0024,
                bezelMat,
                { offsetMode: "inward" },
            ),
        );
        const builtScreen = buildSlopedAperture(0.040, 0.032, 0.034, 0.026, y2kRecess, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "mono-lcd");

        // Handheld phone grip yawed π around +Y so screen (+Z) faces the holder
        stampAuxiliarySocket("Socket_Hand_R", [0, 0.042, -d * 0.5 - 0.006], [0, 1, 0, 0]);

        colliderSpecs.push({ shape: { type: "box", size: [w, h + 0.024, d] }, pos: [0, (h + 0.024) * 0.5, 0] });
    } else if (archetype === "toolgun-deck") {
        defaultMassKg = 1.45;
        // Handheld weapon orientation: muzzle +Z, grip -Z, top-deck screen raked 33° toward -Z/+Y
        const receiverL = 0.24;
        const receiverH = 0.072;
        const receiverW = 0.064;
        const gripH = 0.115;

        // Ergonomic canted pistol grip via side-profile extrusion
        const gripProfile: Vec2[] = [
            [-0.082, 0.0],
            [-0.036, 0.0],
            [-0.022, gripH],
            [-0.068, gripH],
        ];
        bodyGroup.add(
            extrudeProfile(
                "ToolgunGrip",
                gripProfile,
                [],
                makePlaneBasis3D([0, 0, 0], [0, 0, 1], [0, 1, 0]),
                0.036,
                bezelMat,
                { offsetMode: "centered", cornerRadiusM: 0.004 },
            ),
        );

        // Milled aluminum receiver with chamfered edges + MIL-STD-1913 top rail ribs
        bodyGroup.add(chamferPart("ToolgunReceiver", [receiverW, receiverH, receiverL], [0, gripH + receiverH * 0.45, 0.01], chassisMat, 0.006));
        for (let r = 0; r < 6; r++) {
            bodyGroup.add(chamferPart(`RailRib_${r}`, [0.022, 0.006, 0.010], [0, gripH + receiverH * 0.95 + 0.003, 0.015 + r * 0.018], metalMat, 0.001));
        }

        // Flared protective side ears flanking the telemetry deck + right-side lathe rotary mode encoder wheel
        for (const side of [-1, 1]) {
            const earPoly: Vec2[] = [[-0.088, 0.0], [-0.012, 0.0], [-0.018, 0.034], [-0.082, 0.022]];
            bodyGroup.add(
                extrudeProfile(
                    `DeckSideEar_${side > 0 ? "R" : "L"}`,
                    earPoly,
                    [],
                    makePlaneBasis3D([side * 0.029, gripH + receiverH * 0.88, 0], [0, 0, 1], [0, 1, 0]),
                    0.004,
                    metalMat,
                    { offsetMode: "centered", cornerRadiusM: 0.002 },
                ),
            );
        }
        const encoderProfile: Vec2[] = [[0, 0], [0.011, 0], [0.011, 0.009], [0.009, 0.011], [0, 0.011]];
        bodyGroup.add(
            lathePart("ModeEncoderWheel", encoderProfile, 14, [0.032, gripH + receiverH * 0.96, -0.050], metalMat, [0, 0, -Math.PI * 0.5]),
        );
        // 2 diagnostic status pips
        const greenLed = createCadMaterial("DiagGreen", 0x22c55e, { roughness: 0.2, emissive: 0x22c55e, emissiveIntensity: 0.8 });
        bodyGroup.add(lathePart("DiagPip_0", [[0, 0], [0.0025, 0], [0.0025, 0.003], [0, 0.003]], 8, [-0.020, gripH + receiverH * 0.98, -0.012], greenLed));
        bodyGroup.add(lathePart("DiagPip_1", [[0, 0], [0.0025, 0], [0.0025, 0.003], [0, 0.003]], 8, [-0.012, gripH + receiverH * 0.98, -0.012], accentMat));

        // Lathe-turned emitter barrel + twin copper/cyan accelerator coil rings
        const barrelProfile: Vec2[] = [
            [0, 0], [0.017, 0], [0.017, 0.035], [0.013, 0.042], [0.013, 0.095], [0.016, 0.105], [0.016, 0.115], [0, 0.115],
        ];
        bodyGroup.add(
            lathePart("ToolgunBarrel", barrelProfile, 12, [0, gripH + receiverH * 0.45, 0.13], metalMat, [Math.PI * 0.5, 0, 0]),
        );
        bodyGroup.add(ringPart("EmitterCoil_0", 0.024, 0.015, 0.012, 14, [0, gripH + receiverH * 0.45, 0.195], accentMat));
        bodyGroup.add(ringPart("EmitterCoil_1", 0.022, 0.015, 0.010, 14, [0, gripH + receiverH * 0.45, 0.218], accentMat));

        // Angled top-deck telemetry screen facing aft-upward (-Z/+Y) at 33° rake
        const rakeRad = THREE.MathUtils.degToRad(33);
        const normal = new THREE.Vector3(0, Math.sin(rakeRad), -Math.cos(rakeRad)).normalize();
        const uAxis = new THREE.Vector3(-1, 0, 0);
        const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
        const deckOrigin: Vec3 = [0, gripH + receiverH * 0.95 + 0.012, -0.052];
        const screenPlane = makePlaneBasis3D(
            deckOrigin,
            [uAxis.x, uAxis.y, uAxis.z],
            [vAxis.x, vAxis.y, vAxis.z],
        );
        const builtScreen = buildSlopedAperture(0.052, 0.036, 0.044, 0.028, 0.0025, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "vfd");

        stampAuxiliarySocket("Socket_Hand_R", [0, gripH * 0.52, -0.055], [0, 0, 0, 1]);
        stampAuxiliarySocket("Socket_Muzzle", [0, gripH + receiverH * 0.45, 0.245], [0, 0, 0, 1]);

        colliderSpecs.push(
            { shape: { type: "box", size: [receiverW, receiverH, receiverL + 0.11] }, pos: [0, gripH + receiverH * 0.45, 0.06] },
            { shape: { type: "box", size: [0.038, gripH, 0.052] }, pos: [0, gripH * 0.5, -0.055] },
        );
    } else if (archetype === "car-headunit") {
        defaultMassKg = 1.4;
        // ISO 7736 1-DIN 1999 detachable-face car stereo: vehicle forward is +Z, driver fascia faces aft (-Z)
        const w = 0.188;
        const h = 0.058;
        const d = 0.165;

        // Galvanized sheet-metal 1-DIN sleeve + sculpted charcoal detachable faceplate with true VFD aperture cutout
        bodyGroup.add(chamferPart("DinSleeve", [w - 0.008, h - 0.006, d - 0.016], [0, h * 0.5, 0.008], metalMat, 0.002));
        const faceProfile = roundedRectProfile(w, h, 0.004, [0, 0], 2);
        const vfdHole = rectHole2D(-0.010, 0.002, 0.122, 0.032);
        bodyGroup.add(
            extrudeProfile(
                "DetachableFaceplate",
                faceProfile,
                [vfdHole],
                makePlaneBasis3D([0, h * 0.5, -d * 0.5 + 0.016], [1, 0, 0], [0, 1, 0]),
                0.016,
                chassisMat,
                { offsetMode: "inward" },
            ),
        );

        // Left-hand (driver's left = +X when facing -Z) knurled rotary volume/push encoder + translucent cyan light-ring
        const knobProfile: Vec2[] = [[0, 0], [0.013, 0], [0.013, 0.005], [0.0115, 0.007], [0.0115, 0.015], [0.0095, 0.017], [0, 0.017]];
        bodyGroup.add(
            lathePart("VolumeEncoder", knobProfile, 16, [0.068, h * 0.5, -d * 0.5], metalMat, [-Math.PI * 0.5, 0, 0]),
        );
        bodyGroup.add(ringPart("VolumeLightRing", 0.0155, 0.0132, 0.003, 16, [0.068, h * 0.5, -d * 0.5 - 0.0015], accentMat));

        // Recessed upper-brow CD slot lip (0.128 × 0.005 m)
        bodyGroup.add(chamferPart("CdSlotLip", [0.128, 0.005, 0.004], [-0.014, h - 0.007, -d * 0.5 - 0.0005], bezelMat, 0.001));

        // 6 angled preset chiclet keys (1..6) along bottom brow (merged into one draw call)
        const presetKeys: THREE.Mesh[] = [];
        for (let i = 0; i < 6; i++) {
            presetKeys.push(
                chamferPart(`PresetKey_${i + 1}`, [0.016, 0.007, 0.005], [0.036 - i * 0.019, 0.008, -d * 0.5 - 0.002], bezelMat, 0.0012, [-0.15, 0, 0]),
            );
        }
        bodyGroup.add(mergeStaticParts("PresetKeys", presetKeys, bezelMat));
        // SRC / BAND / EQ rockers + red face-release latch button
        for (const [idx, ry] of [0.042, 0.029, 0.016].entries()) {
            bodyGroup.add(chamferPart(`ModeRocker_${idx}`, [0.012, 0.008, 0.005], [-0.080, ry, -d * 0.5 - 0.002], metalMat, 0.001));
        }
        const latchMat = createCadMaterial("ReleaseLatchRed", 0xdc2626, { roughness: 0.35, metalness: 0.15 });
        bodyGroup.add(chamferPart("FaceReleaseLatch", [0.009, 0.009, 0.005], [0.084, 0.012, -d * 0.5 - 0.002], latchMat, 0.0012));

        // 2.2 mm sunken smoked VFD lens window inside DetachableFaceplate cutout facing aft (-Z)
        const screenPlane = makePlaneBasis3D([-0.010, h * 0.5 + 0.002, -d * 0.5], [-1, 0, 0], [0, 1, 0]);
        const builtScreen = buildSlopedAperture(0.122, 0.032, 0.112, 0.026, 0.0022, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "vfd");

        colliderSpecs.push({ shape: { type: "box", size: [w, h, d] }, pos: [0, h * 0.5, 0] });
    } else if (archetype === "appliance-vfd") {
        defaultMassKg = 14.5;
        // Countertop microwave / oven control unit with right-side VFD + revolute door_fl
        const w = 0.520;
        const h = 0.310;
        const d = 0.390;
        const footH = 0.014;
        const doorW = 0.365;
        const panelW = w - doorW;

        const footProfile: Vec2[] = [[0, 0], [0.018, 0], [0.020, footH], [0, footH]];
        for (const fx of [-0.21, 0.21]) {
            for (const fz of [-0.14, 0.14]) {
                bodyGroup.add(lathePart(`Foot_${fx}_${fz}`, footProfile, 10, [fx, 0, fz], bezelMat));
            }
        }
        // Sheet-metal outer wrapper with 6 mm corner radius: solid rear backplate + hollow cooking cavity shell
        const wrapperProfile = roundedRectProfile(w, h, 0.006, [0, 0], 3);
        const rearWallDepth = 0.045;
        const cavityDepth = d - 0.030 - rearWallDepth;
        bodyGroup.add(
            extrudeProfile(
                "ApplianceRearWall",
                wrapperProfile,
                [],
                makePlaneBasis3D([0, footH + h * 0.5, -d * 0.5], [1, 0, 0], [0, 1, 0]),
                rearWallDepth,
                chassisMat,
                { offsetMode: "outward" },
            ),
        );
        const cavMinX = -w * 0.5 + 0.024;
        const cavMaxX = -w * 0.5 + doorW - 0.020;
        const cavMinY = -h * 0.5 + 0.032;
        const cavMaxY = h * 0.5 - 0.032;
        const cavityHole: Vec2[] = [
            [cavMinX, cavMinY],
            [cavMaxX, cavMinY],
            [cavMaxX, cavMaxY],
            [cavMinX, cavMaxY],
        ];
        bodyGroup.add(
            extrudeProfile(
                "ApplianceCavityShell",
                wrapperProfile,
                [cavityHole],
                makePlaneBasis3D([0, footH + h * 0.5, -d * 0.5 + rearWallDepth], [1, 0, 0], [0, 1, 0]),
                cavityDepth,
                chassisMat,
                { offsetMode: "outward" },
            ),
        );
        // Lathe-turned glass turntable platter + roller ring inside cooking cavity
        const cavCenterX = (cavMinX + cavMaxX) * 0.5;
        const cavCenterZ = -d * 0.5 + rearWallDepth + cavityDepth * 0.5;
        const cavFloorY = footH + h * 0.5 + cavMinY;
        const platterMat = createCadMaterial("TurntableGlass", 0x94a3b8, { roughness: 0.18, metalness: 0.12 });
        const platterProfile: Vec2[] = [[0, 0], [0.022, 0], [0.022, 0.008], [0.115, 0.010], [0.122, 0.016], [0.116, 0.017], [0, 0.012]];
        bodyGroup.add(lathePart("TurntablePlatter", platterProfile, 16, [cavCenterX, cavFloorY + 0.001, cavCenterZ], platterMat));
        bodyGroup.add(ringPart("TurntableRollerRing", 0.072, 0.062, 0.007, 14, [cavCenterX, cavFloorY + 0.004, cavCenterZ], bezelMat, [Math.PI * 0.5, 0, 0]));
        // Right-side control column housing: solid back + open-aperture fascia so recessed VFD glass is unobstructed
        const ctrlCx = w * 0.5 - panelW * 0.5;
        const ctrlCy = footH + h * 0.5;
        const ctrlFasciaD = 0.008;
        const ctrlBackD = 0.030 - ctrlFasciaD;
        bodyGroup.add(
            chamferPart("ControlColumnBack", [panelW, h - 0.004, ctrlBackD], [ctrlCx, ctrlCy, d * 0.5 - ctrlFasciaD - ctrlBackD * 0.5], bezelMat, 0.004),
        );
        const vfdOffY = (footH + h - 0.056) - ctrlCy;
        bodyGroup.add(
            extrudeProfile(
                "ControlColumnFascia",
                roundedRectProfile(panelW, h - 0.004, 0.004, [0, 0], 2),
                [rectHole2D(0, vfdOffY, 0.112, 0.044)],
                makePlaneBasis3D([ctrlCx, ctrlCy, d * 0.5], [1, 0, 0], [0, 1, 0]),
                ctrlFasciaD,
                bezelMat,
                { offsetMode: "inward" },
            ),
        );

        // Tactile 3×4 membrane keypad (merged into one draw call) + mechanical door-pop release bar
        const membranePads: THREE.Mesh[] = [];
        for (let r = 0; r < 4; r++) {
            for (let c = 0; c < 3; c++) {
                membranePads.push(
                    chamferPart(
                        `Pad_${r}_${c}`,
                        [0.028, 0.016, 0.0035],
                        [ctrlCx + (c - 1) * 0.036, footH + 0.088 + r * 0.026, d * 0.5 + 0.001],
                        metalMat,
                        0.0008,
                    ),
                );
            }
        }
        bodyGroup.add(mergeStaticParts("MembraneKeypad", membranePads, metalMat));
        bodyGroup.add(
            chamferPart("DoorPopReleaseBar", [panelW - 0.036, 0.026, 0.014], [ctrlCx, footH + 0.032, d * 0.5 + 0.005], metalMat, 0.003),
        );

        // 2 mm recessed smoked VFD window seated cleanly inside ControlColumnFascia cutout
        const screenPlane = makePlaneBasis3D([ctrlCx, footH + h - 0.056, d * 0.5], [1, 0, 0], [0, 1, 0]);
        const builtScreen = buildSlopedAperture(0.112, 0.044, 0.092, 0.028, 0.002, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "vfd");

        colliderSpecs.push(
            { shape: { type: "box", size: [w, h, d - 0.03] }, pos: [0, footH + h * 0.5, -0.015] },
            { shape: { type: "box", size: [panelW, h, 0.03] }, pos: [w * 0.5 - panelW * 0.5, footH + h * 0.5, d * 0.5 - 0.015] },
        );

        // Revolute-hinged left-swing door (`door_fl`, 0..95°) with EMI window + sweepPipe vertical pull handle
        const doorGroup = new THREE.Group();
        doorGroup.name = "door_fl";
        doorGroup.position.set(-w * 0.5, footH, d * 0.5 - 0.015);
        const doorFrameProfile: Vec2[] = [
            [0, 0],
            [doorW - 0.004, 0],
            [doorW - 0.004, h],
            [0, h],
        ];
        const doorWindowHole: Vec2[] = [
            [0.036, 0.044],
            [doorW - 0.046, 0.044],
            [doorW - 0.046, h - 0.044],
            [0.036, h - 0.044],
        ];
        doorGroup.add(
            extrudeProfile(
                "DoorFrame",
                doorFrameProfile,
                [doorWindowHole],
                makePlaneBasis3D([0, 0, 0], [1, 0, 0], [0, 1, 0]),
                0.026,
                chassisMat,
                { offsetMode: "centered", cornerRadiusM: 0.005 },
            ),
        );
        doorGroup.add(chamferPart("DoorEmiWindow", [doorW - 0.082, h - 0.088, 0.006], [doorW * 0.5 - 0.005, h * 0.5, 0], glassMat, 0.001));
        doorGroup.add(
            sweepPipe(
                "DoorPullHandle",
                [
                    [doorW - 0.022, h * 0.5 - 0.085, 0.013],
                    [doorW - 0.022, h * 0.5 - 0.075, 0.044],
                    [doorW - 0.022, h * 0.5 + 0.075, 0.044],
                    [doorW - 0.022, h * 0.5 + 0.085, 0.013],
                ],
                0.0085,
                metalMat,
                { tubularSegments: 14, radialSegments: 8 },
            ),
        );
        root.add(doorGroup);

        // Left-hinged front door leaf extends along +X at front +Z: negative rotation around +Y swings outward into +Z
        const maxDoorRad = Number(THREE.MathUtils.degToRad(95).toFixed(4));
        const doorDrive = {
            type: "angular" as const,
            mode: "force" as const,
            axis: 1 as const,
            stiffness: 18,
            damping: 3.5,
            positionTarget: 0,
            velocityTarget: 0,
        };
        const doorExportJoint: NonNullable<KhrExportNodeSpec["joint"]> = {
            connectedNodeName: bodyGroup.name,
            kind: "revolute",
            axis: [0, 1, 0],
            limits: [-maxDoorRad, 0],
            drive: doorDrive,
        };
        secondaryBodies.push({
            group: doorGroup,
            massKg: 2.1,
            role: "door_fl",
            colliders: [{ shape: { type: "box", size: [doorW, h, 0.03] }, pos: [doorW * 0.5, h * 0.5, 0] }],
            exportJoint: doorExportJoint,
            runtimeJoint: {
                index: 0,
                nodeName: doorGroup.name,
                connectedNodeName: bodyGroup.name,
                kind: "revolute",
                axis: [0, 1, 0],
                limits: [-maxDoorRad, 0],
                enableCollision: false,
                drive: doorDrive,
                drives: [doorDrive],
                anchor1: [doorGroup.position.x, doorGroup.position.y, doorGroup.position.z],
                anchor2: [0, 0, 0],
                role: "door_fl",
            },
        });
    } else if (archetype === "led-marquee") {
        defaultMassKg = 28;
        defaultKinematic = true;
        const w = 1.960;
        const h = 0.480;
        const d = 0.180;

        // Extruded anodized aluminum channel housing stepped back 24 mm behind display cavity + open front bezel fascia
        const cavityDepth = 0.024;
        const channelSection: Vec2[] = [
            [-d * 0.5, 0],
            [d * 0.5 - cavityDepth, 0],
            [d * 0.5 - cavityDepth, h - 0.035],
            [d * 0.5 + 0.055, h - 0.025],
            [d * 0.5 + 0.055, h],
            [-d * 0.5, h],
        ];
        bodyGroup.add(
            extrudeProfile(
                "MarqueeChannelHousing",
                channelSection,
                [],
                makePlaneBasis3D([0, 0, 0], [0, 0, 1], [0, 1, 0]),
                w,
                chassisMat,
                { offsetMode: "centered", cornerRadiusM: 0.004 },
            ),
        );
        const mqFasciaH = h - 0.035;
        const mqScreenCy = h * 0.5 - 0.010;
        bodyGroup.add(
            extrudeProfile(
                "MarqueeFrontFascia",
                roundedRectProfile(w, mqFasciaH, 0.004, [0, 0], 2),
                [rectHole2D(0, mqScreenCy - mqFasciaH * 0.5, w - 0.08, h - 0.09)],
                makePlaneBasis3D([0, mqFasciaH * 0.5, d * 0.5], [1, 0, 0], [0, 1, 0]),
                cavityDepth,
                chassisMat,
                { offsetMode: "inward" },
            ),
        );
        // End-cap service plates + conduit gland + sweepPipe whip
        for (const side of [-1, 1]) {
            bodyGroup.add(chamferPart(`EndCap_${side > 0 ? "R" : "L"}`, [0.016, h + 0.008, d + 0.008], [side * (w * 0.5 + 0.008), h * 0.5, 0], bezelMat, 0.003));
        }
        bodyGroup.add(
            lathePart("ConduitGland", [[0, 0], [0.014, 0], [0.014, 0.016], [0.010, 0.024], [0, 0.024]], 8, [w * 0.5 + 0.016, 0.12, -0.02], metalMat, [0, 0, -Math.PI * 0.5]),
        );
        bodyGroup.add(
            sweepPipe(
                "ConduitWhip",
                [
                    [w * 0.5 + 0.036, 0.12, -0.02],
                    [w * 0.5 + 0.12, 0.09, -0.04],
                    [w * 0.5 + 0.14, -0.04, -0.08],
                ],
                0.007,
                bezelMat,
                { tubularSegments: 10, radialSegments: 6 },
            ),
        );
        // Top mounting eye-bolts (ringPart)
        for (const mx of [-0.74, 0.74]) {
            bodyGroup.add(ringPart(`EyeBolt_${mx}`, 0.024, 0.014, 0.010, 12, [mx, h + 0.022, -0.015], metalMat));
        }

        // 18 mm recessed pitch-black louvered LED matrix face seated cleanly inside MarqueeFrontFascia cutout
        const screenPlane = makePlaneBasis3D([0, mqScreenCy, d * 0.5], [1, 0, 0], [0, 1, 0]);
        const builtScreen = buildSlopedAperture(w - 0.08, h - 0.09, 1.800, 0.320, 0.018, screenPlane, bezelMat, glassMat);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);
        stampNamedScreen(builtScreen, "Socket_Screen", "led-marquee");

        colliderSpecs.push({ shape: { type: "box", size: [w, h, d] }, pos: [0, h * 0.5, 0] });
    } else if (archetype === "fuel-totem") {
        defaultMassKg = 680;
        defaultKinematic = true;
        const w = 1.560;
        const h = 4.800;
        const d = 0.460;

        // Bolted base flange plate with 8 hex anchor nuts (6-sided lathe)
        bodyGroup.add(chamferPart("BaseFlangePlate", [w + 0.24, 0.065, d + 0.24], [0, 0.0325, 0], metalMat, 0.012));
        const nutProfile: Vec2[] = [[0, 0], [0.028, 0], [0.028, 0.028], [0.016, 0.042], [0, 0.042]];
        for (const nx of [-0.72, -0.26, 0.26, 0.72]) {
            for (const nz of [-0.26, 0.26]) {
                bodyGroup.add(lathePart(`AnchorNut_${nx}_${nz}`, nutProfile, 6, [nx, 0.065, nz], metalMat));
            }
        }

        // Twin fluted steel I-beam columns (extrudeProfile)
        const iBeamProfile: Vec2[] = [
            [-0.11, -0.17], [0.11, -0.17], [0.11, -0.13], [0.032, -0.13],
            [0.032, 0.13], [0.11, 0.13], [0.11, 0.17], [-0.11, 0.17],
            [-0.11, 0.13], [-0.032, 0.13], [-0.032, -0.13], [-0.11, -0.13],
        ];
        for (const cx of [-0.62, 0.62]) {
            bodyGroup.add(
                extrudeProfile(
                    `IBeamColumn_${cx > 0 ? "R" : "L"}`,
                    iBeamProfile,
                    [],
                    makePlaneBasis3D([cx, 0.065, 0], [1, 0, 0], [0, 0, -1]),
                    h - 0.80,
                    metalMat,
                    { offsetMode: "outward" },
                ),
            );
        }

        // Central price-cabinet rear spine + 3-aperture front fascia + illuminated upper canopy header cabinet
        const slotYs = [3.42, 2.66, 1.90];
        const totemCoreD = d - 0.04;
        const totemFasciaD = 0.032;
        const totemFrontZ = totemCoreD * 0.5;
        const totemBackD = totemCoreD - totemFasciaD;
        bodyGroup.add(
            chamferPart("PriceCabinetCore", [w - 0.12, 2.75, totemBackD], [0, 2.55, totemFrontZ - totemFasciaD - totemBackD * 0.5], chassisMat, 0.025),
        );
        bodyGroup.add(
            extrudeProfile(
                "PriceCabinetFascia",
                roundedRectProfile(w - 0.12, 2.75, 0.025, [0, 0], 2),
                slotYs.map((sy) => rectHole2D(0, sy - 2.55, 1.22, 0.42)),
                makePlaneBasis3D([0, 2.55, totemFrontZ], [1, 0, 0], [0, 1, 0]),
                totemFasciaD,
                chassisMat,
                { offsetMode: "inward" },
            ),
        );
        bodyGroup.add(chamferPart("CanopyHeaderCabinet", [w + 0.12, 0.84, d + 0.08], [0, h - 0.42, 0.01], accentMat, 0.035));

        // 3 stacked front-recessed 24 mm price bays seated inside PriceCabinetFascia cutouts
        for (let i = 0; i < slotYs.length; i++) {
            const sy = slotYs[i]!;
            const plane = makePlaneBasis3D([0, sy, totemFrontZ], [1, 0, 0], [0, 1, 0]);
            const ap = buildSlopedAperture(1.22, 0.42, 1.120, 0.340, 0.024, plane, bezelMat, glassMat);
            ap.bezelMesh.name = `ScreenBezel_${i}`;
            ap.glassMesh.name = `ScreenGlass_${i}`;
            bodyGroup.add(ap.bezelMesh, ap.glassMesh);
            // Sheet-metal sun louver hood over each price bay
            bodyGroup.add(chamferPart(`SunLouver_${i}`, [1.26, 0.022, 0.095], [0, sy + 0.22, totemFrontZ + 0.045], metalMat, 0.004, [0.16, 0, 0]));
            stampNamedScreen(ap, `Socket_Screen_${i}`, "vfd");
            if (i === 0) {
                stampNamedScreen(ap, "Socket_Screen", "vfd");
            }
        }

        colliderSpecs.push(
            { shape: { type: "box", size: [w + 0.24, 0.12, d + 0.24] }, pos: [0, 0.06, 0] },
            { shape: { type: "box", size: [w, h - 0.12, d] }, pos: [0, 0.12 + (h - 0.12) * 0.5, 0] },
        );
    } else {
        // cash-register: prismatic drawer with bill/coin dividers + 32-key bank + receipt hood + gooseneck VFD turret
        defaultMassKg = 9.2;
        const baseW = 0.380;
        const baseH = 0.098;
        const baseD = 0.420;

        // Heavy steel drawer housing (open +Z front for prismatic CashDrawer)
        bodyGroup.add(chamferPart("RegisterBaseTop", [baseW, 0.018, baseD], [0, baseH - 0.009, 0], chassisMat, 0.003));
        bodyGroup.add(chamferPart("RegisterBaseBack", [baseW, baseH, 0.020], [0, baseH * 0.5, -baseD * 0.5 + 0.010], chassisMat, 0.003));
        bodyGroup.add(chamferPart("RegisterBaseL", [0.020, baseH, baseD], [-baseW * 0.5 + 0.010, baseH * 0.5, 0], chassisMat, 0.003));
        bodyGroup.add(chamferPart("RegisterBaseR", [0.020, baseH, baseD], [baseW * 0.5 - 0.010, baseH * 0.5, 0], chassisMat, 0.003));

        // Sloped POS console wedge via side-profile extrudeProfile
        const wedgePoly: Vec2[] = [[-0.17, 0], [0.14, 0], [0.14, 0.045], [-0.04, 0.145], [-0.17, 0.145]];
        bodyGroup.add(
            extrudeProfile(
                "PosConsoleWedge",
                wedgePoly,
                [],
                makePlaneBasis3D([0, baseH, -0.02], [0, 0, 1], [0, 1, 0]),
                0.340,
                chassisMat,
                { offsetMode: "centered", cornerRadiusM: 0.006 },
            ),
        );

        // 32 stepped mechanical keycaps (4 rows × 8 columns) merged per material (2 draw calls instead of 32)
        const mainKeycaps: THREE.Mesh[] = [];
        const accentKeycaps: THREE.Mesh[] = [];
        for (let r = 0; r < 4; r++) {
            for (let c = 0; c < 8; c++) {
                const isAccent = c >= 6;
                const kc = chamferPart(
                    `Keycap_${r}_${c}`,
                    [0.018, 0.009, 0.016],
                    [-0.088 + c * 0.022, baseH + 0.048 + r * 0.018, 0.085 - r * 0.032],
                    isAccent ? accentMat : metalMat,
                    0.0018,
                    [0.42, 0, 0],
                );
                if (isAccent) accentKeycaps.push(kc);
                else mainKeycaps.push(kc);
            }
        }
        bodyGroup.add(
            mergeStaticParts("Keycaps_Main", mainKeycaps, metalMat),
            mergeStaticParts("Keycaps_Accent", accentKeycaps, accentMat),
        );

        // Receipt printer paper hood with serrated tear bar
        bodyGroup.add(chamferPart("ReceiptPrinterHood", [0.095, 0.062, 0.110], [-0.115, baseH + 0.145, -0.105], bezelMat, 0.006));
        bodyGroup.add(chamferPart("ReceiptTearBar", [0.068, 0.004, 0.006], [-0.115, baseH + 0.178, -0.058], metalMat, 0.0008));

        // 0.18 m tubular gooseneck stalk (sweepPipe) + hooded open-aperture VFD turret
        bodyGroup.add(
            sweepPipe(
                "CustomerGooseneck",
                [
                    [0.115, baseH + 0.125, -0.04],
                    [0.115, baseH + 0.220, -0.01],
                    [0.115, baseH + 0.295, 0.045],
                ],
                0.011,
                metalMat,
                { tubularSegments: 12, radialSegments: 8 },
            ),
        );
        const turretFrontZ = 0.055 + 0.022;
        const turretFasciaD = 0.010;
        const turretBackD = 0.044 - turretFasciaD;
        bodyGroup.add(
            chamferPart("CustomerVfdTurretBack", [0.182, 0.064, turretBackD], [0.115, baseH + 0.315, turretFrontZ - turretFasciaD - turretBackD * 0.5], bezelMat, 0.005),
        );
        bodyGroup.add(
            extrudeProfile(
                "CustomerVfdTurretFascia",
                roundedRectProfile(0.182, 0.064, 0.005, [0, 0], 2),
                [rectHole2D(0, 0, 0.172, 0.054)],
                makePlaneBasis3D([0.115, baseH + 0.315, turretFrontZ], [1, 0, 0], [0, 1, 0]),
                turretFasciaD,
                bezelMat,
                { offsetMode: "inward" },
            ),
        );

        // Clerk/operator-facing screen (raked -Z/+Y), seated cleanly above PosConsoleWedge & clear of ReceiptPrinterHood
        const opRake = THREE.MathUtils.degToRad(36);
        const opNormal = new THREE.Vector3(0, Math.sin(opRake), -Math.cos(opRake)).normalize();
        const opU = new THREE.Vector3(-1, 0, 0);
        const opV = new THREE.Vector3().crossVectors(opNormal, opU).normalize();
        const opPlane = makePlaneBasis3D([0.028, baseH + 0.168, -0.188], [opU.x, opU.y, opU.z], [opV.x, opV.y, opV.z]);
        bodyGroup.add(
            extrudeProfile(
                "OperatorScreenCowl",
                roundedRectProfile(0.194, 0.074, 0.006, [0, 0], 2),
                [rectHole2D(0, 0, 0.180, 0.062)],
                opPlane,
                0.012,
                bezelMat,
                { offsetMode: "inward" },
            ),
        );
        const opAperture = buildSlopedAperture(0.180, 0.062, 0.160, 0.042, 0.006, opPlane, bezelMat, glassMat);
        bodyGroup.add(opAperture.bezelMesh, opAperture.glassMesh);
        stampNamedScreen(opAperture, "Socket_Screen", "vfd");

        // Customer-facing pole VFD display (+Z toward customer) inside CustomerVfdTurretFascia cutout
        const custPlane = makePlaneBasis3D([0.115, baseH + 0.315, turretFrontZ], [1, 0, 0], [0, 1, 0]);
        const custAperture = buildSlopedAperture(0.172, 0.054, 0.160, 0.042, 0.005, custPlane, bezelMat, glassMat);
        custAperture.bezelMesh.name = "CustomerScreenBezel";
        custAperture.glassMesh.name = "CustomerScreenGlass";
        bodyGroup.add(custAperture.bezelMesh, custAperture.glassMesh);
        stampNamedScreen(custAperture, "Socket_Screen_Customer", "vfd");
        stampNamedScreen(custAperture, "Socket_Screen_1", "vfd");

        colliderSpecs.push(
            { shape: { type: "box", size: [baseW, baseH, baseD] }, pos: [0, baseH * 0.5, 0] },
            { shape: { type: "box", size: [0.34, 0.15, 0.30] }, pos: [0, baseH + 0.075, -0.02] },
        );

        // Prismatic CashDrawer sliding outward along +Z (0..0.22 m) with bill & coin tray dividers inside
        const drawerGroup = new THREE.Group();
        drawerGroup.name = "CashDrawer";
        drawerGroup.position.set(0, 0.010, 0.010);
        const trayW = baseW - 0.048;
        const trayH = baseH - 0.026;
        const trayD = baseD - 0.040;
        drawerGroup.add(chamferPart("DrawerFloor", [trayW, 0.010, trayD], [0, 0.005, 0], metalMat, 0.0015));
        for (let div = -1; div <= 1; div++) {
            drawerGroup.add(chamferPart(`BillDivider_${div}`, [0.006, trayH * 0.72, trayD * 0.52], [div * 0.078, trayH * 0.38, -0.06], bezelMat, 0.001));
        }
        drawerGroup.add(chamferPart("CoinDividerCross", [trayW - 0.012, trayH * 0.65, 0.006], [0, trayH * 0.34, 0.055], bezelMat, 0.001));
        drawerGroup.add(chamferPart("DrawerFront", [baseW - 0.044, baseH - 0.022, 0.018], [0, (baseH - 0.022) * 0.5, trayD * 0.5], bezelMat, 0.003));
        drawerGroup.add(
            lathePart("DrawerKeyhole", [[0, 0], [0.009, 0], [0.009, 0.006], [0.007, 0.008], [0, 0.008]], 10, [0, (baseH - 0.022) * 0.5, trayD * 0.5 + 0.009], accentMat, [Math.PI * 0.5, 0, 0]),
        );
        root.add(drawerGroup);

        const drawerDrive = {
            type: "linear" as const,
            mode: "force" as const,
            axis: 2 as const,
            stiffness: 45,
            damping: 8,
            positionTarget: 0,
            velocityTarget: 0,
        };
        const drawerExportJoint: NonNullable<KhrExportNodeSpec["joint"]> = {
            connectedNodeName: bodyGroup.name,
            kind: "prismatic",
            axis: [0, 0, 1],
            limits: [0, 0.22],
            drive: drawerDrive,
        };
        secondaryBodies.push({
            group: drawerGroup,
            massKg: 1.8,
            role: "drawer",
            colliders: [{ shape: { type: "box", size: [trayW, trayH, trayD] }, pos: [0, trayH * 0.5, 0] }],
            exportJoint: drawerExportJoint,
            runtimeJoint: {
                index: 0,
                nodeName: drawerGroup.name,
                connectedNodeName: bodyGroup.name,
                kind: "prismatic",
                axis: [0, 0, 1],
                limits: [0, 0.22],
                enableCollision: false,
                drive: drawerDrive,
                drives: [drawerDrive],
                anchor1: [drawerGroup.position.x, drawerGroup.position.y, drawerGroup.position.z],
                anchor2: [0, 0, 0],
                role: "drawer",
            },
        });
    }

    const massKg = Math.max(0.05, options?.massKg ?? defaultMassKg);
    const isKinematic = options?.isKinematic ?? defaultKinematic;

    root.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(root);

    const primaryBody = buildBodySpecFromGroup(bodyGroup, massKg, isKinematic, colliderSpecs, "screen", null);
    const allBodies: KhrBodySpec[] = [primaryBody];

    for (const sec of secondaryBodies) {
        const b = buildBodySpecFromGroup(sec.group, sec.massKg, false, sec.colliders, sec.role, sec.runtimeJoint);
        exportJointByNode.set(sec.group, sec.exportJoint);
        allBodies.push(b);
    }

    const totalDynamicMass = allBodies.reduce((acc, b) => acc + (b.isKinematic ? 0 : b.mass), 0);

    return {
        scene: root,
        bodies: allBodies,
        triggers: [],
        wheels: [],
        propellers: [],
        sockets,
        socketPoses,
        totalDynamicMass,
        centerOfMass: primaryBody.centerOfMass,
    };
}

/**
 * Exports any of the 12 `[1, 1, 1]` SI screen archetypes to a validated `KHR_physics_rigid_bodies` binary `.glb`,
 * preserving all `Socket_Screen*` metadata, auxiliary sockets, compound colliders, and KHR joints.
 */
export async function exportScreenKhrGlb(
    archetype: ScreenArchetypeId = "crt-tv",
    options?: CompileScreenOptions,
): Promise<ArrayBuffer> {
    ensureHeadlessFileReader();
    const bundle = compileScreenBundle(archetype, options);
    const root = bundle.scene;

    // Track original materials before export sanitization replaces them so zero GPU resources leak
    const origMats = new Set<THREE.Material>();
    root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
            if (m instanceof THREE.Material) origMats.add(m);
        }
        if (obj.geometry instanceof THREE.BufferGeometry) {
            if (obj.geometry.getAttribute("_cadBary")) obj.geometry.deleteAttribute("_cadBary");
            if (obj.geometry.getAttribute("_cadEdge")) obj.geometry.deleteAttribute("_cadEdge");
        }
    });

    const tempMats = sanitizeMaterialsForGlbExport(root, { stripProceduralTextures: true });

    try {
        const specs: KhrExportNodeSpec[] = [];

        for (const body of bundle.bodies) {
            const bodyObj = body.object;
            const exportJoint = exportJointByNode.get(bodyObj);
            specs.push({
                nodeName: body.nodeName,
                motion: {
                    isKinematic: body.isKinematic,
                    mass: body.mass,
                },
                ...(exportJoint ? { joint: exportJoint } : {}),
                extras: {
                    bodyRole: body.role ?? "screen",
                    screenArchetype: archetype,
                },
            });

            for (let i = 0; i < body.colliders.length; i++) {
                const c = body.colliders[i]!;
                const colNode = new THREE.Object3D();
                colNode.name = `${body.nodeName}_Col_${i}`;
                colNode.position.set(c.localPosition[0], c.localPosition[1], c.localPosition[2]);
                colNode.scale.set(1, 1, 1);
                bodyObj.add(colNode);
                specs.push({
                    nodeName: colNode.name,
                    collider: {
                        shape: c.shape as KhrImplicitShape,
                        friction: c.friction,
                        restitution: c.restitution,
                    },
                });
            }
        }

        for (const sockKey of Object.keys(bundle.socketPoses)) {
            const pose = bundle.socketPoses[sockKey]!;
            const node = root.getObjectByName(pose.name);
            if (node) {
                specs.push({
                    nodeName: node.name,
                    extras: {
                        ...(node.userData ?? {}),
                        socketId: pose.name,
                    },
                });
            }
        }

        return await exportKhrGlb(root, specs, {
            kolmoScreenVersion: 2,
            screenArchetype: archetype,
        });
    } finally {
        disposeObjectTree(root);
        disposeMaterialResources([...origMats, ...tempMats], true);
    }
}
