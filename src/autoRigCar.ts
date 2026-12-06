import * as THREE from "three";
import { GLTFLoader, type GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import {
    computeShapeInertia,
    ensureHeadlessFileReader,
    exportKhrGlb,
    loadKhrGlb,
    type CurveData,
    type EcctrlWheelTag,
    type KhrAssetBundle,
    type KhrExportNodeSpec,
} from "@khr3/core";
import { solveWheelLoads } from "@khr3/core/vehicle";

export interface IngestPlayableGlbOptions {
    /** Target vehicle length in SI metres when raw mesh dimensions fall outside `[2.0 .. 9.0] m` (`default: 4.4`). */
    readonly targetLengthM?: number;
    /** Target chassis + cabin mass in kg (`default: 1320`). */
    readonly massKg?: number;
    /** Engine power in HP (`default: 240`). */
    readonly engineHorsepower?: number;
}

const WHEEL_NAME_RE = /(?:^|[_.\-\s])(wheel|tire|tyre|rim|wheen)(?:[_.\-\s\d]|$)/i;

function samplePacejkaCurve(B: number, C: number, E: number, physicalSlipAtOne: number): CurveData {
    const segments = 64;
    const points = Array.from({ length: segments + 1 }, (_, i) => {
        const x = i / segments;
        const s = x * physicalSlipAtOne;
        const bs = B * s;
        const inner = bs - E * (bs - Math.atan(bs));
        const y = Math.sin(C * Math.atan(inner));
        const dInner = B * (1 - E + E / (1 + bs * bs));
        const dyDx = (Math.cos(C * Math.atan(inner)) * C * dInner) / (1 + inner * inner);
        const tangent = Math.atan(dyDx * physicalSlipAtOne);
        return { x, y, r_in: tangent, r_out: tangent };
    });
    return { samples: 128, points };
}

const DEFAULT_ENGINE_TORQUE_CURVE: CurveData = {
    samples: 64,
    points: [
        { x: 0.0, y: 0.68, r_out: 0.45 },
        { x: 0.22, y: 0.86, r_in: 0.35, r_out: 0.32 },
        { x: 0.58, y: 1.0, r_in: 0.0, r_out: 0.0 },
        { x: 0.84, y: 0.92, r_in: -0.25, r_out: -0.45 },
        { x: 0.94, y: 0.73, r_in: -1.177, w_out: 0 },
        { x: 1.0, y: 0.0, w_in: 0 },
    ],
};

const DEFAULT_STEER_ANGLE_CURVE: CurveData = {
    samples: 64,
    points: [
        { x: 0.0, y: 1.0, r_out: 0.0 },
        { x: 0.18, y: 0.96, r_in: -0.15, r_out: -0.35 },
        { x: 0.55, y: 0.56, r_in: -0.45, r_out: -0.32 },
        { x: 1.0, y: 0.34, r_in: -0.15 },
    ],
};

const DEFAULT_LNG_SLIP_CURVE = samplePacejkaCurve(10, 1.9, 0.97, 1);
const DEFAULT_LAT_SLIP_CURVE = samplePacejkaCurve(12, 1.65, 0.95, Math.PI / 2);

function isHeadlessEnv(): boolean {
    return typeof document === "undefined" && (typeof createImageBitmap === "undefined" || typeof self === "undefined");
}

function createRawGltfLoader(): GLTFLoader {
    const loader = new GLTFLoader();
    try {
        loader.setMeshoptDecoder(MeshoptDecoder);
    }
    catch {
        // Optional decoder in environments without WASM support
    }
    if (isHeadlessEnv()) {
        loader.register((parser: GLTFParser) => ({
            name: "kolmo_headless_tex",
            loadTexture(textureIndex: number): Promise<THREE.Texture> {
                const tex = new THREE.Texture();
                tex.flipY = false;
                parser.associations.set(tex, { textures: textureIndex } as never);
                return Promise.resolve(tex);
            },
        }));
    }
    return loader;
}

interface BakedMeshEntry {
    name: string;
    geometry: THREE.BufferGeometry;
    material: THREE.Material;
    box: THREE.Box3;
    center: THREE.Vector3;
    size: THREE.Vector3;
}

function cloneSingleMaterial(mat: THREE.Material | THREE.Material[] | undefined): THREE.Material {
    const base = Array.isArray(mat) ? mat[0] : mat;
    if (base)
        return base.clone();
    return new THREE.MeshStandardMaterial({ color: "#cbd5e1", roughness: 0.55, metalness: 0.2, flatShading: true });
}

function extractSubsetGeometry(src: THREE.BufferGeometry, triIndices: readonly number[]): THREE.BufferGeometry {
    const nonIdx = src.index ? src.toNonIndexed() : src;
    const pos = nonIdx.getAttribute("position");
    const nrm = nonIdx.getAttribute("normal");
    const uv = nonIdx.getAttribute("uv");
    const col = nonIdx.getAttribute("color");

    const vCount = triIndices.length * 3;
    const outPos = new Float32Array(vCount * 3);
    const outNrm = nrm ? new Float32Array(vCount * 3) : null;
    const outUv = uv ? new Float32Array(vCount * 2) : null;
    const outCol = col ? new Float32Array(vCount * 3) : null;

    for (let i = 0; i < triIndices.length; i++) {
        const t = triIndices[i]!;
        for (let k = 0; k < 3; k++) {
            const sv = t * 3 + k;
            const dv = i * 3 + k;
            outPos[dv * 3] = pos.getX(sv);
            outPos[dv * 3 + 1] = pos.getY(sv);
            outPos[dv * 3 + 2] = pos.getZ(sv);
            if (outNrm && nrm) {
                outNrm[dv * 3] = nrm.getX(sv);
                outNrm[dv * 3 + 1] = nrm.getY(sv);
                outNrm[dv * 3 + 2] = nrm.getZ(sv);
            }
            if (outUv && uv) {
                outUv[dv * 2] = uv.getX(sv);
                outUv[dv * 2 + 1] = uv.getY(sv);
            }
            if (outCol && col) {
                outCol[dv * 3] = col.getX(sv);
                outCol[dv * 3 + 1] = col.getY(sv);
                outCol[dv * 3 + 2] = col.getZ(sv);
            }
        }
    }
    if (nonIdx !== src)
        nonIdx.dispose();

    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.BufferAttribute(outPos, 3));
    if (outNrm)
        out.setAttribute("normal", new THREE.BufferAttribute(outNrm, 3));
    else
        out.computeVertexNormals();
    if (outUv)
        out.setAttribute("uv", new THREE.BufferAttribute(outUv, 2));
    if (outCol)
        out.setAttribute("color", new THREE.BufferAttribute(outCol, 3));
    out.computeBoundingBox();
    out.computeBoundingSphere();
    return out;
}

function buildFallbackWheelGeometry(radius: number, width: number): THREE.BufferGeometry {
    const geo = new THREE.CylinderGeometry(radius, radius, width, 16, 1);
    geo.rotateZ(Math.PI * 0.5);
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
}

/**
 * Ingests ANY `.glb` binary (already-tagged KHR vehicle/assembly OR raw untagged Blender/Sketchfab/Tripo car mesh)
 * and returns a validated, immediately driveable `@khr3/core` `KhrAssetBundle` with:
 * - Baked `[1, 1, 1]` SI metre node transforms (`+Y` up, `+Z` forward),
 * - Auto-separated 4-corner wheel meshes (or cylindrical wheel cuts on single-mesh fused cars),
 * - Tire crowns seated at `Y = 0` (`wheel.position[1] = -radius`, `<ShapeCastWheel>` origin at `[x, 0, z]`),
 * - Exact chassis compound box colliders, `solveWheelLoads` springs/dampers, and KHR Pacejka `CurveLUT` drive curves.
 */
export async function ingestPlayableGlb(
    input: ArrayBuffer | Uint8Array,
    options: IngestPlayableGlbOptions = {},
): Promise<KhrAssetBundle> {
    ensureHeadlessFileReader();
    const ab: ArrayBuffer = input instanceof Uint8Array
        ? (input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer)
        : input;

    // 1. Fast path: already a valid KHR_physics_rigid_bodies `.glb` with wheels or propellers
    try {
        const existing = await loadKhrGlb(ab);
        if (existing.wheels.length > 0 || existing.propellers.length > 0)
            return existing;
    }
    catch {
        // Raw untagged or non-unit-scale GLB: proceed through headless auto-gate + wheel rigger
    }

    const loader = createRawGltfLoader();
    const gltf = await loader.parseAsync(ab, "");
    gltf.scene.updateMatrixWorld(true);

    // 2. Bake all mesh world matrices into vertex coordinates and measure raw bounds
    const rawEntries: BakedMeshEntry[] = [];
    const overallBox = new THREE.Box3();
    gltf.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry)
            return;
        const srcPos = mesh.geometry.getAttribute("position");
        if (!srcPos || srcPos.count < 3)
            return;
        const geo = mesh.geometry.clone();
        geo.applyMatrix4(mesh.matrixWorld);
        if (geo.getAttribute("normal"))
            geo.normalizeNormals();
        else
            geo.computeVertexNormals();
        geo.computeBoundingBox();
        const box = geo.boundingBox!.clone();
        if (box.isEmpty()) {
            geo.dispose();
            return;
        }
        overallBox.union(box);
        let fullName = mesh.name || "";
        for (let p = mesh.parent; p && p !== gltf.scene; p = p.parent) {
            if (p.name)
                fullName = fullName ? `${p.name}_${fullName}` : p.name;
        }
        rawEntries.push({
            name: fullName || `part_${rawEntries.length}`,
            geometry: geo,
            material: cloneSingleMaterial(mesh.material),
            box,
            center: box.getCenter(new THREE.Vector3()),
            size: box.getSize(new THREE.Vector3()),
        });
    });

    if (rawEntries.length === 0 || overallBox.isEmpty()) {
        throw new Error("ingestPlayableGlb: GLB contains no valid triangle geometry");
    }

    // 3. Orient longest horizontal span along +Z, center X/Z at 0, seat ground contact at Y = 0, and scale to SI metres
    const rawSize = overallBox.getSize(new THREE.Vector3());
    const rawCenter = overallBox.getCenter(new THREE.Vector3());
    const rotate90Y = rawSize.x > rawSize.z * 1.18;
    const horizLen = rotate90Y ? rawSize.x : rawSize.z;
    const targetLen = options.targetLengthM ?? 4.4;
    const scale = horizLen < 2.0 || horizLen > 9.0 ? targetLen / Math.max(1e-4, horizLen) : 1.0;

    const bakeMat = new THREE.Matrix4();
    const shiftToOrigin = new THREE.Matrix4().makeTranslation(-rawCenter.x, -overallBox.min.y, -rawCenter.z);
    const rotMat = rotate90Y ? new THREE.Matrix4().makeRotationY(Math.PI * 0.5) : new THREE.Matrix4();
    const scaleMat = new THREE.Matrix4().makeScale(scale, scale, scale);
    bakeMat.multiplyMatrices(scaleMat, rotMat).multiply(shiftToOrigin);

    const normBox = new THREE.Box3();
    for (const entry of rawEntries) {
        entry.geometry.applyMatrix4(bakeMat);
        if (entry.geometry.getAttribute("normal"))
            entry.geometry.normalizeNormals();
        entry.geometry.computeBoundingBox();
        entry.box.copy(entry.geometry.boundingBox!);
        entry.box.getCenter(entry.center);
        entry.box.getSize(entry.size);
        normBox.union(entry.box);
    }

    const totalSize = normBox.getSize(new THREE.Vector3());
    const W = Math.max(0.8, totalSize.x);
    const H = Math.max(0.5, totalSize.y);
    const L = Math.max(1.6, totalSize.z);

    // 4. Separate 4 wheel corners (`fl`: +X/+Z, `fr`: -X/+Z, `rl`: +X/-Z, `rr`: -X/-Z) vs chassis meshes
    type CornerTag = "fl" | "fr" | "rl" | "rr";
    const cornerTagFor = (x: number, z: number): CornerTag => `${z >= 0 ? "f" : "r"}${x >= 0 ? "l" : "r"}`;

    const wheelCandidates: Record<CornerTag, BakedMeshEntry[]> = { fl: [], fr: [], rl: [], rr: [] };
    const bodyEntries: BakedMeshEntry[] = [];

    for (const entry of rawEntries) {
        const namedWheel = WHEEL_NAME_RE.test(entry.name);
        const roundSideAspect = Math.max(entry.size.y, entry.size.z) / Math.max(1e-3, Math.min(entry.size.y, entry.size.z));
        const looksLikeWheelSubmesh =
            entry.box.min.y < H * 0.16 &&
            entry.size.y >= H * 0.14 &&
            entry.size.y <= H * 0.62 &&
            entry.size.x <= W * 0.42 &&
            Math.abs(entry.center.x) >= W * 0.22 &&
            Math.abs(entry.center.z) >= L * 0.14 &&
            roundSideAspect <= 1.38;

        if (namedWheel || looksLikeWheelSubmesh) {
            wheelCandidates[cornerTagFor(entry.center.x, entry.center.z)].push(entry);
        }
        else {
            bodyEntries.push(entry);
        }
    }

    const cornerOrder: readonly CornerTag[] = ["fl", "fr", "rl", "rr"];
    const hasAllFourSubmeshWheels = cornerOrder.every((tag) => wheelCandidates[tag].length > 0);

    interface BuiltWheelCorner {
        tag: CornerTag;
        group: THREE.Group;
        hubWorld: [number, number, number];
        radius: number;
        width: number;
    }

    const builtWheels: BuiltWheelCorner[] = [];

    if (hasAllFourSubmeshWheels) {
        for (const tag of cornerOrder) {
            const parts = wheelCandidates[tag];
            const wBox = new THREE.Box3();
            for (const p of parts)
                wBox.union(p.box);
            const wCenter = wBox.getCenter(new THREE.Vector3());
            const wSize = wBox.getSize(new THREE.Vector3());
            const radius = Math.max(0.16, Math.min(0.65, Math.max(wSize.y, wSize.z) * 0.5));
            const width = Math.max(0.14, Math.min(0.48, wSize.x));
            const hubY = Math.max(radius, wCenter.y);
            const grp = new THREE.Group();
            grp.name = `wheel_${tag}`;
            for (let i = 0; i < parts.length; i++) {
                const p = parts[i]!;
                p.geometry.translate(-wCenter.x, -hubY, -wCenter.z);
                p.geometry.computeBoundingBox();
                p.geometry.computeBoundingSphere();
                const m = new THREE.Mesh(p.geometry, p.material);
                m.name = `wheel_${tag}_mesh_${i}`;
                m.castShadow = true;
                m.receiveShadow = true;
                grp.add(m);
            }
            builtWheels.push({
                tag,
                group: grp,
                hubWorld: [wCenter.x, hubY, wCenter.z],
                radius,
                width,
            });
        }
    }
    else {
        // Put any partial wheel candidates back into bodyEntries and slice 4 wheel cylinders cleanly from fused geometry
        for (const tag of cornerOrder) {
            for (const p of wheelCandidates[tag])
                bodyEntries.push(p);
        }

        // Estimate front/rear axle Z and outer track X from lowest outer vertices
        const quadZs: Record<CornerTag, number[]> = { fl: [], fr: [], rl: [], rr: [] };
        const quadMaxX: Record<CornerTag, number> = { fl: 0, fr: 0, rl: 0, rr: 0 };
        const lowY = H * 0.14;
        const outX = W * 0.20;
        for (const entry of bodyEntries) {
            const nonIdx = entry.geometry.index ? entry.geometry.toNonIndexed() : entry.geometry;
            const pos = nonIdx.getAttribute("position");
            const triCount = Math.floor(pos.count / 3);
            for (let t = 0; t < triCount; t++) {
                const cx = (pos.getX(t * 3) + pos.getX(t * 3 + 1) + pos.getX(t * 3 + 2)) / 3;
                const cy = (pos.getY(t * 3) + pos.getY(t * 3 + 1) + pos.getY(t * 3 + 2)) / 3;
                const cz = (pos.getZ(t * 3) + pos.getZ(t * 3 + 1) + pos.getZ(t * 3 + 2)) / 3;
                if (cy <= lowY && Math.abs(cx) >= outX) {
                    const tag = cornerTagFor(cx, cz);
                    quadZs[tag].push(cz);
                    if (Math.abs(cx) > quadMaxX[tag])
                        quadMaxX[tag] = Math.abs(cx);
                }
            }
            if (nonIdx !== entry.geometry)
                nonIdx.dispose();
        }

        const medianOr = (arr: number[], fb: number): number => {
            if (arr.length === 0)
                return fb;
            const sorted = [...arr].sort((a, b) => a - b);
            return sorted[Math.floor(sorted.length * 0.5)]!;
        };
        const frontZ = (medianOr(quadZs.fl, L * 0.31) + medianOr(quadZs.fr, L * 0.31)) * 0.5;
        const rearZ = (medianOr(quadZs.rl, -L * 0.31) + medianOr(quadZs.rr, -L * 0.31)) * 0.5;
        const estR = Math.max(0.24, Math.min(0.46, Math.min(H * 0.28, L * 0.088)));
        const estW = Math.max(0.18, Math.min(W * 0.22, estR * 0.78));
        const cutR2 = (estR * 1.06) * (estR * 1.06);

        const cornerDefs: Array<{ tag: CornerTag; signX: 1 | -1; az: number; xOuter: number; xInner: number; meshes: THREE.Mesh[] }> = cornerOrder.map((tag) => {
            const signX: 1 | -1 = tag.endsWith("l") ? 1 : -1;
            const az = tag.startsWith("f") ? frontZ : rearZ;
            const xOuter = quadMaxX[tag] > W * 0.24 ? quadMaxX[tag] : W * 0.46;
            const xInner = Math.max(W * 0.18, xOuter - estW * 1.2);
            return { tag, signX, az, xOuter, xInner, meshes: [] };
        });

        const nextBodyEntries: BakedMeshEntry[] = [];
        for (const entry of bodyEntries) {
            const nonIdx = entry.geometry.index ? entry.geometry.toNonIndexed() : entry.geometry;
            const pos = nonIdx.getAttribute("position");
            const triCount = Math.floor(pos.count / 3);
            const bodyTris: number[] = [];
            const cornerTris: Record<CornerTag, number[]> = { fl: [], fr: [], rl: [], rr: [] };

            for (let t = 0; t < triCount; t++) {
                const cx = (pos.getX(t * 3) + pos.getX(t * 3 + 1) + pos.getX(t * 3 + 2)) / 3;
                const cy = (pos.getY(t * 3) + pos.getY(t * 3 + 1) + pos.getY(t * 3 + 2)) / 3;
                const cz = (pos.getZ(t * 3) + pos.getZ(t * 3 + 1) + pos.getZ(t * 3 + 2)) / 3;
                let matched: CornerTag | null = null;
                for (const cd of cornerDefs) {
                    if (cx * cd.signX < cd.xInner)
                        continue;
                    const dy = cy - estR;
                    const dz = cz - cd.az;
                    if (dy * dy + dz * dz <= cutR2) {
                        matched = cd.tag;
                        break;
                    }
                }
                if (matched)
                    cornerTris[matched].push(t);
                else
                    bodyTris.push(t);
            }

            // Reject accidental body-fender scrapes when no real tire cylinder (< 12 tris) exists at that corner
            for (const cd of cornerDefs) {
                const tris = cornerTris[cd.tag];
                if (tris.length > 0 && tris.length < 12) {
                    bodyTris.push(...tris);
                    tris.length = 0;
                }
            }

            for (const cd of cornerDefs) {
                const tris = cornerTris[cd.tag];
                if (tris.length > 0) {
                    const wGeo = extractSubsetGeometry(nonIdx, tris);
                    const hubX = cd.signX * (cd.xOuter - estW * 0.5);
                    wGeo.translate(-hubX, -estR, -cd.az);
                    wGeo.computeBoundingBox();
                    wGeo.computeBoundingSphere();
                    const wm = new THREE.Mesh(wGeo, entry.material.clone());
                    wm.name = `wheel_${cd.tag}_${entry.name}`;
                    wm.castShadow = true;
                    wm.receiveShadow = true;
                    cd.meshes.push(wm);
                }
            }

            if (bodyTris.length > 0 && bodyTris.length < triCount) {
                const bGeo = extractSubsetGeometry(nonIdx, bodyTris);
                entry.geometry.dispose();
                nextBodyEntries.push({
                    ...entry,
                    geometry: bGeo,
                    box: bGeo.boundingBox!.clone(),
                    center: bGeo.boundingBox!.getCenter(new THREE.Vector3()),
                    size: bGeo.boundingBox!.getSize(new THREE.Vector3()),
                });
            }
            else if (bodyTris.length === triCount) {
                nextBodyEntries.push(entry);
            }
            else {
                entry.geometry.dispose();
            }

            if (nonIdx !== entry.geometry)
                nonIdx.dispose();
        }
        bodyEntries.length = 0;
        bodyEntries.push(...nextBodyEntries);

        const fallbackTireMat = new THREE.MeshStandardMaterial({ color: "#1e2229", roughness: 0.85, metalness: 0.08, flatShading: true });
        for (const cd of cornerDefs) {
            const hubX = cd.signX * (cd.xOuter - estW * 0.5);
            const grp = new THREE.Group();
            grp.name = `wheel_${cd.tag}`;
            if (cd.meshes.length > 0) {
                for (const m of cd.meshes)
                    grp.add(m);
            }
            else {
                const m = new THREE.Mesh(buildFallbackWheelGeometry(estR, estW), fallbackTireMat);
                m.name = `wheel_${cd.tag}_fallback`;
                m.castShadow = true;
                grp.add(m);
            }
            builtWheels.push({
                tag: cd.tag,
                group: grp,
                hubWorld: [hubX, estR, cd.az],
                radius: estR,
                width: estW,
            });
        }
    }

    // 5. Shift the entire asset down so `Y = 0` is the exact average tire crown (`hubY + radius -> 0`)
    const crownY = builtWheels.reduce((acc, w) => acc + (w.hubWorld[1] + w.radius), 0) / builtWheels.length;

    const root = new THREE.Group();
    root.name = gltf.scene.name || "AutoRiggedCar";
    const chassis = new THREE.Group();
    chassis.name = "Chassis";
    root.add(chassis);

    const bodyBox = new THREE.Box3();
    for (let i = 0; i < bodyEntries.length; i++) {
        const b = bodyEntries[i]!;
        b.geometry.translate(0, -crownY, 0);
        b.geometry.computeBoundingBox();
        b.geometry.computeBoundingSphere();
        bodyBox.union(b.geometry.boundingBox!);
        const m = new THREE.Mesh(b.geometry, b.material);
        m.name = `Chassis_Mesh_${i}`;
        m.castShadow = true;
        m.receiveShadow = true;
        chassis.add(m);
    }

    if (bodyBox.isEmpty()) {
        bodyBox.set(new THREE.Vector3(-W * 0.44, -0.35, -L * 0.46), new THREE.Vector3(W * 0.44, H - crownY, L * 0.46));
    }

    const r3 = (n: number): number => Math.round(n * 1000) / 1000;
    const r2 = (n: number): number => Math.round(n * 100) / 100;

    // Underbody clearance floor so chassis box collider never drags below wheel hubs on bumps
    const minColY = Math.max(bodyBox.min.y, -builtWheels[0]!.radius * 0.85);
    const maxColY = Math.max(minColY + 0.35, bodyBox.max.y);
    const colSize: [number, number, number] = [
        r3(Math.max(0.6, (bodyBox.max.x - bodyBox.min.x) * 0.9)),
        r3(Math.max(0.35, maxColY - minColY)),
        r3(Math.max(1.2, (bodyBox.max.z - bodyBox.min.z) * 0.94)),
    ];
    const colCenter: [number, number, number] = [
        r3((bodyBox.min.x + bodyBox.max.x) * 0.5),
        r3((minColY + maxColY) * 0.5),
        r3((bodyBox.min.z + bodyBox.max.z) * 0.5),
    ];

    const colNode = new THREE.Object3D();
    colNode.name = "Chassis_Collider_0";
    colNode.position.set(colCenter[0], colCenter[1], colCenter[2]);
    chassis.add(colNode);

    // Driver seat & exit sockets in tire-crown frame
    const seatNode = new THREE.Object3D();
    seatNode.name = "Socket_DriverSeat";
    seatNode.position.set(r3(W * 0.2), r3(Math.max(0.15, (minColY + maxColY) * 0.42)), r3(L * 0.04));
    chassis.add(seatNode);

    const exitNode = new THREE.Object3D();
    exitNode.name = "Socket_DriverExit";
    exitNode.position.set(r3(W * 0.85 + 0.55), r3(Math.max(0.55, maxColY * 0.5)), r3(L * 0.04));
    chassis.add(exitNode);

    const massKg = Math.max(400, options.massKg ?? 1320);
    // Realistic low CoM seated near the Y = 0 tire crown plane so high-speed turns stay planted
    const comY = r3(Math.min(0.12, Math.max(-0.18, minColY + (maxColY - minColY) * 0.34)));
    const comZ = r3(colCenter[2]);
    const centerOfMass: [number, number, number] = [0, comY, comZ];
    const inertiaDiagonal = computeShapeInertia({ type: "box", size: colSize }, massKg);

    const specs: KhrExportNodeSpec[] = [
        {
            nodeName: "Chassis",
            motion: {
                mass: massKg,
                centerOfMass,
                inertiaDiagonal,
                inertiaOrientation: [0, 0, 0, 1],
            },
            extras: { role: "chassis" },
        },
        {
            nodeName: "Chassis_Collider_0",
            collider: {
                shape: { type: "box", size: colSize },
                friction: 0.55,
                restitution: 0.08,
            },
        },
        {
            nodeName: "Socket_DriverSeat",
            extras: { socketId: "driverSeat" },
        },
        {
            nodeName: "Socket_DriverExit",
            extras: { socketId: "driverExit" },
        },
    ];

    const maxSteerAngle = r3(Math.PI / 5.5);
    const wheelTags: EcctrlWheelTag[] = [];
    const wheelMetaByName = new Map<string, {
        position: [number, number, number];
        radius: number;
        width: number;
        steer: boolean;
        drive: boolean;
        brake: boolean;
        travel: number;
        sag: number;
    }>();

    for (const bw of builtWheels) {
        const posCrown: [number, number, number] = [
            r3(bw.hubWorld[0]),
            r3(bw.hubWorld[1] - crownY),
            r3(bw.hubWorld[2]),
        ];
        bw.group.position.set(posCrown[0], posCrown[1], posCrown[2]);
        root.add(bw.group);

        const radius = r3(bw.radius);
        const width = r3(bw.width);
        const sag = r3(Math.min(0.14, Math.max(0.06, radius * 0.28)));
        const travel = r3(radius + sag);
        const steer = bw.tag.startsWith("f");

        wheelMetaByName.set(bw.group.name, {
            position: posCrown,
            radius,
            width,
            steer,
            drive: true,
            brake: true,
            travel,
            sag,
        });
        wheelTags.push({
            nodeName: bw.group.name,
            object: bw.group,
            position: posCrown,
            radius,
            width,
            steer,
            drive: true,
            brake: true,
            travel,
            sag,
            driveTorqueWeight: 0.25,
            tireGripFactor: 1.05,
        });
    }

    const solved = solveWheelLoads(wheelTags, massKg, centerOfMass);
    for (const { tag, cornerMassKg, springK, dampingC } of solved) {
        const meta = wheelMetaByName.get(tag.nodeName)!;
        const sk = r2(springK);
        const dc = r2(dampingC);
        const maxForce = r2(cornerMassKg * 9.81);
        const maxBrakeTorque = r2(cornerMassKg * 9.81 * meta.radius);
        specs.push({
            nodeName: tag.nodeName,
            wheel: {
                radius: meta.radius,
                width: meta.width,
                steering: meta.steer,
                propulsion: meta.drive,
                suspensionTravel: meta.travel,
                suspensionStiffness: sk,
                suspensionDampingCompression: dc,
                suspensionDampingRebound: dc,
                maxForce,
                ...(meta.steer ? { maxSteeringAngle: maxSteerAngle } : {}),
            },
            extras: {
                role: "wheel",
                ecctrlWheel: {
                    ...meta,
                    driveTorqueWeight: 0.25,
                    tireGripFactor: 1.05,
                    lngSlipRatioCurveData: DEFAULT_LNG_SLIP_CURVE,
                    latSlipRatioCurveData: DEFAULT_LAT_SLIP_CURVE,
                    springK: sk,
                    dampingC: dc,
                    maxBrakeTorque,
                    ...(meta.steer ? { maxSteeringAngle: maxSteerAngle } : {}),
                },
            },
        });
    }

    const hp = Math.max(90, Math.round(options.engineHorsepower ?? 240));
    const riggedGlb = await exportKhrGlb(root, specs, {
        tune: {
            controlMode: "VELOCITY",
            engineHorsepower: hp,
            engineMaxRPM: 6500,
            gearRatios: [3.55, 2.18, 1.42, 1.0, 0.82],
            finalDriveRatio: 3.42,
            transmissionMode: "auto",
            shiftUpRPM: 5600,
            shiftDownRPM: 2300,
            shiftCooldown: 0.32,
            steerRate: r3(Math.PI * 2.2),
            maxSteerAngle,
            reverseTorqueScale: 1,
            reverseRPMScale: 0.45,
            engineTorqueCurveData: DEFAULT_ENGINE_TORQUE_CURVE,
            steerAngleCurveData: DEFAULT_STEER_ANGLE_CURVE,
        },
    });

    // Dispose temporary construction scene before loading clean KHR template bundle
    root.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh) {
            m.geometry?.dispose();
            if (Array.isArray(m.material))
                m.material.forEach((mt) => mt.dispose());
            else
                m.material?.dispose();
        }
    });

    return loadKhrGlb(riggedGlb);
}
