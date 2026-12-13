/**
 * `@pinkaphant/kolmo/screens` — Headless `[1, 1, 1]` SI procedural screen CAD compiler.
 *
 * Pure `three` + `@khr3/core` + `src/cad/` module with zero React, DOM, Rapier, or frame-loop imports.
 * Compiles 5 faceted `[1, 1, 1]` SI display archetypes (`"crt-tv" | "flat-monitor" | "handheld-phone" | "arcade-cabinet" | "jumbotron"`)
 * stamping the canonical `Socket_Screen` contract (`screenSizeM: [widthM, heightM]`, `screenAspect`, `+Z` outward normal, `+Y` screen-up).
 */
import * as THREE from "three";
import {
    assertSceneIdentityWorldScale,
    computeShapeInertia,
    ensureHeadlessFileReader,
    exportKhrGlb,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrColliderSpec,
    type KhrExportNodeSpec,
    type KhrImplicitShape,
    type KhrSocketPose,
} from "@khr3/core";
import {
    boxPart,
    createCadMaterial,
    extrudeProfile,
    finalizeGeometry,
    loftSections,
    makePlaneBasis3D,
    sweepPipe,
    type PlaneBasis3D,
    type Vec2,
    type Vec3,
} from "../cad/index.ts";

export const SCREEN_ARCHETYPE_IDS = [
    "crt-tv",
    "flat-monitor",
    "handheld-phone",
    "arcade-cabinet",
    "jumbotron",
] as const;

export type ScreenArchetypeId = (typeof SCREEN_ARCHETYPE_IDS)[number];

export interface CompileScreenOptions {
    /** Optional chassis hex color override (e.g. `0xcfd6e0` or `"#334155"`). */
    readonly bodyColor?: number | string;
    /** Optional trim/bezel hex color override. */
    readonly bezelColor?: number | string;
    /** Optional mass override in kg (defaults to realistic SI mass per archetype). */
    readonly massKg?: number;
    /** Optional kinematic flag (`default: true` for `"jumbotron"`, `false` for all other archetypes). */
    readonly isKinematic?: boolean;
}

export interface ScreenSocketMetadata {
    readonly socketId: string;
    readonly screenSizeM: readonly [number, number];
    readonly screenAspect: number;
}

interface BuiltAperture {
    readonly bezelMesh: THREE.Mesh;
    readonly glassMesh: THREE.Mesh;
    readonly center: [number, number, number];
    readonly quaternion: [number, number, number, number];
    readonly screenSizeM: [number, number];
}

function toHexColor(c: number | string | undefined, fallback: number): number {
    if (typeof c === "number" && Number.isFinite(c)) return c;
    if (typeof c === "string" && c.trim().length > 0) return new THREE.Color(c).getHex();
    return fallback;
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
    bezelMesh.name = "InnerBezel";
    bezelMesh.castShadow = true;
    bezelMesh.receiveShadow = true;

    const gPos = new Float32Array([
        I0[0], I0[1], I0[2], I1[0], I1[1], I1[2], I2[0], I2[1], I2[2],
        I0[0], I0[1], I0[2], I2[0], I2[1], I2[2], I3[0], I3[1], I3[2],
    ]);
    const glassRaw = new THREE.BufferGeometry();
    glassRaw.setAttribute("position", new THREE.BufferAttribute(gPos, 3));
    const glassMesh = new THREE.Mesh(finalizeGeometry(glassRaw, { flatShading: true, forceBoxUVs: true }), glassMat);
    glassMesh.name = "ScreenGlass";
    glassMesh.userData = { isScreenGlass: true };
    glassMesh.receiveShadow = true;

    const center = toWorld(0, 0, -recessDepth);
    const basisMat = new THREE.Matrix4().set(
        plane.uAxis[0], plane.vAxis[0], plane.normal[0], 0,
        plane.uAxis[1], plane.vAxis[1], plane.normal[1], 0,
        plane.uAxis[2], plane.vAxis[2], plane.normal[2], 0,
        0, 0, 0, 1,
    );
    const quat = new THREE.Quaternion().setFromRotationMatrix(basisMat).normalize();

    return {
        bezelMesh,
        glassMesh,
        center: [center[0], center[1], center[2]],
        quaternion: [quat.x, quat.y, quat.z, quat.w],
        screenSizeM: [Math.round(innerW * 10000) / 10000, Math.round(innerH * 10000) / 10000],
    };
}

/**
 * Reads `[widthM, heightM]` in SI metres from `Socket_Screen`'s `node.userData.screenSizeM`.
 */
export function readScreenSocketSizeM(
    root: THREE.Object3D,
    socketName = "Socket_Screen",
): [number, number] | null {
    const node = root.getObjectByName(socketName);
    const raw = node?.userData?.screenSizeM;
    if (
        Array.isArray(raw) &&
        raw.length === 2 &&
        typeof raw[0] === "number" &&
        typeof raw[1] === "number" &&
        Number.isFinite(raw[0]) &&
        Number.isFinite(raw[1]) &&
        raw[0] > 0 &&
        raw[1] > 0
    ) {
        return [raw[0], raw[1]];
    }
    return null;
}

/**
 * Stamps a canonical `Socket_Screen` node onto `host` with `[1, 1, 1]` scale, `+Z` outward normal,
 * `+Y` screen-up, and `userData: { socketId, screenSizeM: [widthM, heightM], screenAspect }`.
 */
export function attachScreenSocketNode(
    host: THREE.Object3D,
    position: readonly [number, number, number],
    quaternion: readonly [number, number, number, number],
    screenSizeM: readonly [number, number],
    socketName = "Socket_Screen",
): { readonly node: THREE.Object3D; readonly pose: KhrSocketPose } {
    const existing = host.getObjectByName(socketName);
    if (existing && existing.parent) {
        existing.parent.remove(existing);
    }
    const widthM = Math.max(1e-4, screenSizeM[0]);
    const heightM = Math.max(1e-4, screenSizeM[1]);
    const aspect = Math.round((widthM / heightM) * 10000) / 10000;

    const node = new THREE.Object3D();
    node.name = socketName;
    node.position.set(position[0], position[1], position[2]);
    node.quaternion.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]).normalize();
    node.scale.set(1, 1, 1);
    const meta: ScreenSocketMetadata = {
        socketId: socketName,
        screenSizeM: [widthM, heightM],
        screenAspect: aspect,
    };
    node.userData = { ...meta };
    host.add(node);

    const pose: KhrSocketPose = {
        name: socketName,
        position: [position[0], position[1], position[2]],
        quaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
        parentPartName: host.name || null,
    };
    return { node, pose };
}

/**
 * Synchronously compiles one of the 5 `[1, 1, 1]` SI faceted screen archetypes into a validated `KhrAssetBundle`.
 */
export function compileScreenBundle(
    archetype: ScreenArchetypeId = "crt-tv",
    options?: CompileScreenOptions,
): KhrAssetBundle {
    const root = new THREE.Group();
    root.name = `KolmoScreen_${archetype}`;
    const bodyGroup = new THREE.Group();
    bodyGroup.name = "Chassis";
    root.add(bodyGroup);

    const matBody = createCadMaterial(
        "Mat_ScreenBody",
        toHexColor(options?.bodyColor, archetype === "crt-tv" ? 0xcfd6e0 : archetype === "arcade-cabinet" ? 0x1e293b : 0x334155),
        { roughness: 0.48, metalness: 0.24 },
    );
    const matBezel = createCadMaterial(
        "Mat_ScreenBezel",
        toHexColor(options?.bezelColor, 0x1e222a),
        { roughness: 0.64, metalness: 0.12 },
    );
    const matRear = createCadMaterial("Mat_ScreenRear", 0x3b4252, { roughness: 0.72, metalness: 0.08 });
    const matGrille = createCadMaterial("Mat_ScreenGrille", 0x4b5565, { roughness: 0.6, metalness: 0.18 });
    const matGlass = createCadMaterial("Mat_ScreenGlass", 0x070b12, { roughness: 0.16, metalness: 0.14 });
    const matCord = createCadMaterial("Mat_ScreenCord", 0x181b22, { roughness: 0.75, metalness: 0.04 });
    const matLed = createCadMaterial("Mat_ScreenLed", 0x38bdf8, {
        emissive: 0x38bdf8,
        emissiveIntensity: 0.9,
        noCadShader: true,
    });
    const matAccent = createCadMaterial("Mat_ScreenAccent", 0xf59e0b, {
        emissive: 0xd97706,
        emissiveIntensity: 0.45,
        roughness: 0.35,
        noCadShader: true,
    });

    let builtScreen: BuiltAperture;
    let defaultMassKg: number;
    let colliderSpecs: Array<{
        readonly name: string;
        readonly shape: KhrImplicitShape;
        readonly pos: [number, number, number];
    }>;
    const sockets: Record<string, [number, number, number]> = {};
    const socketPoses: Record<string, KhrSocketPose> = {};

    if (archetype === "crt-tv") {
        // 24-inch 4:3 Flat CRT (`screenSizeM: [0.48, 0.36]`)
        const w = 0.68;
        const h = 0.54;
        const zFront = 0.22;
        const screenCenterY = 0.295;
        const outerApW = 0.516;
        const outerApH = 0.396;
        const innerW = 0.48;
        const innerH = 0.36;

        bodyGroup.add(boxPart("PlinthBase", [0.58, 0.036, 0.36], [0, 0.018, 0.01], matBezel));
        const hw = w * 0.5;
        const outer: Vec2[] = [
            [-hw, 0.036],
            [hw, 0.036],
            [hw, h],
            [-hw, h],
        ];
        const hole: Vec2[] = [
            [-outerApW * 0.5, screenCenterY - outerApH * 0.5],
            [outerApW * 0.5, screenCenterY - outerApH * 0.5],
            [outerApW * 0.5, screenCenterY + outerApH * 0.5],
            [-outerApW * 0.5, screenCenterY + outerApH * 0.5],
        ];
        bodyGroup.add(
            extrudeProfile("FrontFascia", outer, [hole], makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]), 0.065, matBody, {
                offsetMode: "inward",
                cornerRadiusM: 0.012,
                cornerSegs: 1,
            }),
            boxPart("SpeakerWingL", [0.048, 0.38, 0.008], [-0.295, screenCenterY, zFront + 0.002], matGrille),
            boxPart("SpeakerWingR", [0.048, 0.38, 0.008], [0.295, screenCenterY, zFront + 0.002], matGrille),
            boxPart("PowerButton", [0.024, 0.012, 0.008], [-0.18, 0.064, zFront + 0.003], matBezel),
            boxPart("PowerLed", [0.007, 0.007, 0.007], [-0.145, 0.064, zFront + 0.003], matLed),
            loftSections(
                "RearBell",
                { z: -0.14, yBot: 0.08, yTop: 0.49, halfWBot: 0.25, halfWTop: 0.24 },
                { z: zFront - 0.065, yBot: 0.036, yTop: 0.535, halfWBot: 0.33, halfWTop: 0.33 },
                matRear,
            ),
            loftSections(
                "CathodeNeck",
                { z: -0.25, yBot: 0.19, yTop: 0.39, halfWBot: 0.11, halfWTop: 0.11 },
                { z: -0.14, yBot: 0.14, yTop: 0.44, halfWBot: 0.18, halfWTop: 0.18 },
                matBezel,
            ),
            sweepPipe(
                "PowerCord",
                [
                    [0.12, 0.11, -0.15],
                    [0.16, 0.04, -0.28],
                    [0.06, 0.008, -0.44],
                ],
                0.0075,
                matCord,
            ),
        );

        const apPlane = makePlaneBasis3D([0, screenCenterY, zFront], [1, 0, 0], [0, 1, 0]);
        builtScreen = buildSlopedAperture(outerApW, outerApH, innerW, innerH, 0.016, apPlane, matBezel, matGlass);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);

        defaultMassKg = 34;
        colliderSpecs = [
            {
                name: "Col_CrtMain",
                shape: { type: "box", size: [0.68, 0.54, 0.47] },
                pos: [0, 0.27, -0.015],
            },
        ];
    } else if (archetype === "flat-monitor") {
        // 27-inch 16:9 desktop monitor (`screenSizeM: [0.598, 0.336]`)
        const innerW = 0.598;
        const innerH = 0.336;
        const outerW = 0.626;
        const outerH = 0.366;
        const screenCenterY = 0.315;
        const zFront = 0.036;

        bodyGroup.add(
            boxPart("StandFoot", [0.24, 0.012, 0.19], [0, 0.006, 0.01], matBezel),
            boxPart("StandNeck", [0.052, 0.24, 0.032], [0, 0.13, -0.032], matBody),
            boxPart("VesaHub", [0.11, 0.11, 0.024], [0, screenCenterY, -0.006], matBezel),
            boxPart("PanelBack", [outerW, outerH, 0.028], [0, screenCenterY, zFront - 0.022], matBody),
            boxPart("StatusLed", [0.008, 0.004, 0.006], [0.27, screenCenterY - outerH * 0.5 + 0.007, zFront + 0.002], matLed),
        );

        const outer: Vec2[] = [
            [-outerW * 0.5, screenCenterY - outerH * 0.5],
            [outerW * 0.5, screenCenterY - outerH * 0.5],
            [outerW * 0.5, screenCenterY + outerH * 0.5],
            [-outerW * 0.5, screenCenterY + outerH * 0.5],
        ];
        const hole: Vec2[] = [
            [-innerW * 0.5 - 0.004, screenCenterY - innerH * 0.5 - 0.004],
            [innerW * 0.5 + 0.004, screenCenterY - innerH * 0.5 - 0.004],
            [innerW * 0.5 + 0.004, screenCenterY + innerH * 0.5 + 0.004],
            [-innerW * 0.5 - 0.004, screenCenterY + innerH * 0.5 + 0.004],
        ];
        bodyGroup.add(
            extrudeProfile("SlimBezel", outer, [hole], makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]), 0.008, matBezel, {
                offsetMode: "inward",
                cornerRadiusM: 0.006,
                cornerSegs: 1,
            }),
        );

        const apPlane = makePlaneBasis3D([0, screenCenterY, zFront], [1, 0, 0], [0, 1, 0]);
        builtScreen = buildSlopedAperture(innerW + 0.008, innerH + 0.008, innerW, innerH, 0.003, apPlane, matBezel, matGlass);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);

        defaultMassKg = 5.4;
        colliderSpecs = [
            {
                name: "Col_MonitorFoot",
                shape: { type: "box", size: [0.24, 0.02, 0.19] },
                pos: [0, 0.01, 0.01],
            },
            {
                name: "Col_MonitorPanel",
                shape: { type: "box", size: [outerW, outerH, 0.044] },
                pos: [0, screenCenterY, zFront - 0.018],
            },
        ];
    } else if (archetype === "handheld-phone") {
        // Pocket smartphone (`screenSizeM: [0.068, 0.142]`, includes `Socket_Hand_R` grip mount)
        const innerW = 0.068;
        const innerH = 0.142;
        const outerW = 0.076;
        const outerH = 0.156;
        const depth = 0.0095;
        const centerY = outerH * 0.5;
        const zFront = depth * 0.5;

        bodyGroup.add(
            boxPart("PhoneChassis", [outerW, outerH, depth - 0.002], [0, centerY, -0.001], matBody),
            boxPart("CameraBump", [0.026, 0.028, 0.0025], [-0.018, centerY + 0.048, -depth * 0.5 - 0.001], matBezel),
            boxPart("SidePowerKey", [0.0018, 0.016, 0.0035], [outerW * 0.5 + 0.0008, centerY + 0.02, 0], matAccent),
        );

        const outer: Vec2[] = [
            [-outerW * 0.5, 0],
            [outerW * 0.5, 0],
            [outerW * 0.5, outerH],
            [-outerW * 0.5, outerH],
        ];
        const hole: Vec2[] = [
            [-innerW * 0.5 - 0.0015, centerY - innerH * 0.5 - 0.0015],
            [innerW * 0.5 + 0.0015, centerY - innerH * 0.5 - 0.0015],
            [innerW * 0.5 + 0.0015, centerY + innerH * 0.5 + 0.0015],
            [-innerW * 0.5 - 0.0015, centerY + innerH * 0.5 + 0.0015],
        ];
        bodyGroup.add(
            extrudeProfile("PhoneFrame", outer, [hole], makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]), 0.0022, matBezel, {
                offsetMode: "inward",
                cornerRadiusM: 0.007,
                cornerSegs: 1,
            }),
        );

        const apPlane = makePlaneBasis3D([0, centerY, zFront], [1, 0, 0], [0, 1, 0]);
        builtScreen = buildSlopedAperture(innerW + 0.003, innerH + 0.003, innerW, innerH, 0.0008, apPlane, matBezel, matGlass);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);

        // Stamp `Socket_Hand_R` rotated 180° around +Y so the screen faces the player (`-Z` camera view in FPS)
        const handQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
        const handNode = new THREE.Object3D();
        handNode.name = "Socket_Hand_R";
        handNode.position.set(0, centerY - 0.032, -depth * 0.5 - 0.008);
        handNode.quaternion.copy(handQuat);
        handNode.scale.set(1, 1, 1);
        handNode.userData = { socketId: "Socket_Hand_R" };
        bodyGroup.add(handNode);

        const hPos: [number, number, number] = [handNode.position.x, handNode.position.y, handNode.position.z];
        const hQuat: [number, number, number, number] = [handQuat.x, handQuat.y, handQuat.z, handQuat.w];
        sockets.Socket_Hand_R = hPos;
        socketPoses.Socket_Hand_R = {
            name: "Socket_Hand_R",
            position: hPos,
            quaternion: hQuat,
            parentPartName: bodyGroup.name,
        };

        defaultMassKg = 0.21;
        colliderSpecs = [
            {
                name: "Col_PhoneSlab",
                shape: { type: "box", size: [outerW, outerH, Math.max(0.012, depth)] },
                pos: [0, centerY, 0],
            },
        ];
    } else if (archetype === "arcade-cabinet") {
        // Upright RambutanOS arcade cabinet with 20° raked CRT (`screenSizeM: [0.46, 0.345]`)
        const tiltRad = THREE.MathUtils.degToRad(20);
        const sinT = Math.sin(tiltRad);
        const cosT = Math.cos(tiltRad);
        const vDir: Vec3 = [0, cosT, -sinT];
        const innerW = 0.46;
        const innerH = 0.345;
        const outerW = 0.54;
        const outerH = 0.41;

        bodyGroup.add(
            boxPart("CabPedestal", [0.68, 0.92, 0.72], [0, 0.46, -0.02], matBody),
            boxPart("CoinDoor", [0.34, 0.42, 0.018], [0, 0.44, 0.345], matBezel),
            boxPart("ControlDeck", [0.68, 0.11, 0.30], [0, 0.96, 0.27], matBezel),
            boxPart("JoystickP1", [0.024, 0.075, 0.024], [-0.18, 1.045, 0.28], matAccent),
            boxPart("JoystickP2", [0.024, 0.075, 0.024], [0.10, 1.045, 0.28], matLed),
            boxPart("SideWallL", [0.036, 0.92, 0.62], [-0.322, 1.38, -0.05], matBody),
            boxPart("SideWallR", [0.036, 0.92, 0.62], [0.322, 1.38, -0.05], matBody),
            boxPart("RearBackboard", [0.64, 0.92, 0.04], [0, 1.38, -0.34], matRear),
            boxPart("MarqueeCanopy", [0.68, 0.16, 0.26], [0, 1.76, 0.14], matAccent),
        );

        const facePlane = makePlaneBasis3D([0, 1.31, 0.11], [1, 0, 0], vDir);
        const outer: Vec2[] = [
            [-outerW * 0.5, -outerH * 0.5],
            [outerW * 0.5, -outerH * 0.5],
            [outerW * 0.5, outerH * 0.5],
            [-outerW * 0.5, outerH * 0.5],
        ];
        const hole: Vec2[] = [
            [-innerW * 0.5 - 0.016, -innerH * 0.5 - 0.016],
            [innerW * 0.5 + 0.016, -innerH * 0.5 - 0.016],
            [innerW * 0.5 + 0.016, innerH * 0.5 + 0.016],
            [-innerW * 0.5 - 0.016, innerH * 0.5 + 0.016],
        ];
        bodyGroup.add(
            extrudeProfile("ArcadeShroud", outer, [hole], facePlane, 0.04, matBezel, {
                offsetMode: "inward",
            }),
        );
        builtScreen = buildSlopedAperture(innerW + 0.032, innerH + 0.032, innerW, innerH, 0.018, facePlane, matBezel, matGlass);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);

        defaultMassKg = 115;
        colliderSpecs = [
            {
                name: "Col_ArcadeLower",
                shape: { type: "box", size: [0.68, 1.02, 0.78] },
                pos: [0, 0.51, 0.03],
            },
            {
                name: "Col_ArcadeUpper",
                shape: { type: "box", size: [0.68, 0.82, 0.62] },
                pos: [0, 1.43, -0.05],
            },
        ];
    } else {
        // `"jumbotron"` — Stadium / rally arena LED jumbotron (`screenSizeM: [9.6, 5.4]`)
        const innerW = 9.6;
        const innerH = 5.4;
        const outerW = 10.4;
        const outerH = 6.1;
        const pylonH = 4.2;
        const screenCenterY = pylonH + outerH * 0.5;
        const zFront = 0.55;

        bodyGroup.add(
            boxPart("FootingL", [1.6, 0.35, 2.2], [-3.4, 0.175, 0], matBezel),
            boxPart("FootingR", [1.6, 0.35, 2.2], [3.4, 0.175, 0], matBezel),
            boxPart("PylonL", [0.72, pylonH, 0.72], [-3.4, pylonH * 0.5 + 0.15, 0], matRear),
            boxPart("PylonR", [0.72, pylonH, 0.72], [3.4, pylonH * 0.5 + 0.15, 0], matRear),
            boxPart("CrossBeam", [8.2, 0.48, 0.64], [0, pylonH - 0.1, 0], matBezel),
            boxPart("JumbotronCabinet", [outerW, outerH, 1.02], [0, screenCenterY, 0], matBody),
            boxPart("SpeakerArrayL", [0.85, 3.6, 0.65], [-outerW * 0.5 - 0.48, screenCenterY, 0.08], matGrille),
            boxPart("SpeakerArrayR", [0.85, 3.6, 0.65], [outerW * 0.5 + 0.48, screenCenterY, 0.08], matGrille),
            boxPart("TopSponsorCrown", [6.4, 0.68, 0.38], [0, pylonH + outerH + 0.34, 0.12], matAccent),
        );

        const outer: Vec2[] = [
            [-outerW * 0.5, screenCenterY - outerH * 0.5],
            [outerW * 0.5, screenCenterY - outerH * 0.5],
            [outerW * 0.5, screenCenterY + outerH * 0.5],
            [-outerW * 0.5, screenCenterY + outerH * 0.5],
        ];
        const hole: Vec2[] = [
            [-innerW * 0.5 - 0.08, screenCenterY - innerH * 0.5 - 0.08],
            [innerW * 0.5 + 0.08, screenCenterY - innerH * 0.5 - 0.08],
            [innerW * 0.5 + 0.08, screenCenterY + innerH * 0.5 + 0.08],
            [-innerW * 0.5 - 0.08, screenCenterY + innerH * 0.5 + 0.08],
        ];
        bodyGroup.add(
            extrudeProfile("JumbotronHood", outer, [hole], makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]), 0.18, matBezel, {
                offsetMode: "inward",
            }),
        );
        const apPlane = makePlaneBasis3D([0, screenCenterY, zFront], [1, 0, 0], [0, 1, 0]);
        builtScreen = buildSlopedAperture(innerW + 0.16, innerH + 0.16, innerW, innerH, 0.08, apPlane, matBezel, matGlass);
        bodyGroup.add(builtScreen.bezelMesh, builtScreen.glassMesh);

        defaultMassKg = 4200;
        colliderSpecs = [
            {
                name: "Col_PylonL",
                shape: { type: "box", size: [1.5, pylonH + 0.2, 1.8] },
                pos: [-3.4, (pylonH + 0.2) * 0.5, 0],
            },
            {
                name: "Col_PylonR",
                shape: { type: "box", size: [1.5, pylonH + 0.2, 1.8] },
                pos: [3.4, (pylonH + 0.2) * 0.5, 0],
            },
            {
                name: "Col_JumbotronHead",
                shape: { type: "box", size: [outerW + 1.9, outerH, 1.15] },
                pos: [0, screenCenterY, 0.05],
            },
        ];
    }

    const stamped = attachScreenSocketNode(
        bodyGroup,
        builtScreen.center,
        builtScreen.quaternion,
        builtScreen.screenSizeM,
        "Socket_Screen",
    );
    sockets.Socket_Screen = [...stamped.pose.position];
    socketPoses.Socket_Screen = stamped.pose;

    const massKg = Math.max(0.05, options?.massKg ?? defaultMassKg);
    const isKinematic = options?.isKinematic ?? archetype === "jumbotron";

    root.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(root);

    const bbox = new THREE.Box3().setFromObject(root);
    const size = bbox.isEmpty() ? new THREE.Vector3(0.5, 0.5, 0.5) : bbox.getSize(new THREE.Vector3());
    const center = bbox.isEmpty() ? new THREE.Vector3(0, 0.25, 0) : bbox.getCenter(new THREE.Vector3());
    const com: [number, number, number] = [
        Math.round(center.x * 10000) / 10000,
        Math.round(center.y * 10000) / 10000,
        Math.round(center.z * 10000) / 10000,
    ];
    const approxBoxShape: KhrImplicitShape = {
        type: "box",
        size: [Math.max(0.02, size.x), Math.max(0.02, size.y), Math.max(0.02, size.z)],
    };
    const inertiaDiagonal = computeShapeInertia(approxBoxShape, massKg);

    const colliders: KhrColliderSpec[] = colliderSpecs.map((cs) => ({
        shape: cs.shape,
        localPosition: cs.pos,
        localQuaternion: [0, 0, 0, 1],
        friction: 0.65,
        restitution: 0.08,
    }));

    const bodySpec: KhrBodySpec = {
        nodeName: bodyGroup.name,
        object: bodyGroup,
        isKinematic,
        mass: massKg,
        centerOfMass: com,
        inertiaDiagonal,
        inertiaOrientation: [0, 0, 0, 1],
        linearVelocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        gravityFactor: 1,
        localPosition: [0, 0, 0],
        localQuaternion: [0, 0, 0, 1],
        colliders,
        joint: null,
        role: "screen",
    };

    return {
        scene: root,
        bodies: [bodySpec],
        triggers: [],
        wheels: [],
        propellers: [],
        sockets,
        socketPoses,
        totalDynamicMass: isKinematic ? 0 : massKg,
        centerOfMass: com,
    };
}

/**
 * Exports any of the 5 `[1, 1, 1]` SI screen archetypes to a validated `KHR_physics_rigid_bodies` binary `.glb`,
 * preserving `Socket_Screen` (`screenSizeM`, `screenAspect`), `Socket_Hand_R` (on `"handheld-phone"`), and box colliders.
 */
export async function exportScreenKhrGlb(
    archetype: ScreenArchetypeId = "crt-tv",
    options?: CompileScreenOptions,
): Promise<ArrayBuffer> {
    ensureHeadlessFileReader();
    const bundle = compileScreenBundle(archetype, options);
    const root = bundle.scene;
    const body = bundle.bodies[0]!;
    const bodyObj = body.object;

    const specs: KhrExportNodeSpec[] = [
        {
            nodeName: body.nodeName,
            motion: {
                isKinematic: body.isKinematic,
                mass: body.mass,
                centerOfMass: [...body.centerOfMass],
                inertiaDiagonal: [...body.inertiaDiagonal],
                inertiaOrientation: [...body.inertiaOrientation],
            },
            extras: {
                bodyRole: "screen",
                screenArchetype: archetype,
            },
        },
    ];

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

    return exportKhrGlb(root, specs, {
        kolmoScreenVersion: 1,
        screenArchetype: archetype,
    });
}
