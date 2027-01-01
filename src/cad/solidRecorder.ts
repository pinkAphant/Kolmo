/**
 * Drawing code that used to build meshes records khr3 CAD solids instead.
 *
 * Each `SolidGeometry` keeps the solids it stands for and the transform its drawing code applied
 * (`translate`, `rotateX`, `applyMatrix4`, ...). Meshes and groups still place those solids, so a
 * drawing keeps its structure, and `recordSolids` reads every solid back in its body's frame.
 * Nothing here triangulates: khr3's compiler draws the recorded solids.
 */
import * as THREE from "three";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/** Solids in their own frame, before the drawing's transforms. */
export type BaseSolid =
    | { kind: "box"; size: Vec3; borderRadius?: number }
    | { kind: "cylinder"; height: number; radiusTop: number; radiusBottom: number; segments: number }
    | { kind: "sphere"; radius: number; segments: number }
    /** `[radius, y]` profile revolved about local +Y. */
    | { kind: "revolve"; profile: Vec2[]; segments: number }
    /** Outline in local XY, extruded along local Z and centred on it. */
    | { kind: "profile"; outline: Vec2[]; holes: Vec2[][]; depth: number }
    /** Closed rings, equally sampled, in local coordinates. */
    | { kind: "loft"; rings: Vec3[][] }
    /** A round wire swept along local points. */
    | { kind: "sweep"; radius: number; points: Vec3[]; segments: number };

export interface SolidLeaf { readonly base: BaseSolid; readonly matrix: THREE.Matrix4 }

export class SolidGeometry extends THREE.BufferGeometry {
    readonly leaves: SolidLeaf[];
    constructor(leaves: readonly SolidLeaf[] = []) {
        super();
        this.leaves = leaves.map(l => ({ base: l.base, matrix: l.matrix.clone() }));
    }
    static of(base: BaseSolid, matrix = new THREE.Matrix4()) {
        return new SolidGeometry([{ base, matrix }]);
    }
    // three routes translate, rotate*, scale, lookAt and applyQuaternion through applyMatrix4.
    override applyMatrix4(matrix: THREE.Matrix4) {
        for (const leaf of this.leaves) leaf.matrix.premultiply(matrix);
        return this;
    }
    override clone() {
        return new SolidGeometry(this.leaves) as this;
    }
    override dispose() {}
}

const asSolids = (geometry: THREE.BufferGeometry) => {
    if (!(geometry instanceof SolidGeometry)) throw new TypeError(`Expected recorded CAD solids, got ${geometry.type}`);
    return geometry;
};

/** `THREE.CylinderGeometry` as a CAD cylinder. */
export function cylinderSolid(radiusTop = 1, radiusBottom = 1, height = 1, radialSegments = 32) {
    return SolidGeometry.of({ kind: "cylinder", radiusTop, radiusBottom, height, segments: radialSegments });
}

/** A flat `THREE.CircleGeometry` facing +Z, drawn as a disc `thickness` deep. */
export function discSolid(radius = 1, segments = 32, thickness = 0.0004) {
    return SolidGeometry.of({ kind: "cylinder", radiusTop: radius, radiusBottom: radius, height: thickness, segments },
        new THREE.Matrix4().makeRotationX(Math.PI / 2));
}

/** A flat `THREE.PlaneGeometry` facing +Z, drawn as a plate `thickness` deep. */
export function plateSolid(width = 1, height = 1, thickness = 0.0004) {
    return SolidGeometry.of({ kind: "box", size: [width, height, thickness] });
}

export function boxSolid(width: number, height: number, depth: number, borderRadius?: number) {
    return SolidGeometry.of({ kind: "box", size: [width, height, depth], ...(borderRadius && { borderRadius }) });
}

export function sphereSolid(radius: number, segments = 16) {
    return SolidGeometry.of({ kind: "sphere", radius, segments });
}

export function loftSolid(rings: Vec3[][]) {
    return SolidGeometry.of({ kind: "loft", rings });
}

/** Merges several recorded geometries, as `mergeClean` merged meshes. */
export function mergeSolids(geometries: readonly THREE.BufferGeometry[]) {
    return new SolidGeometry(geometries.flatMap(g => asSolids(g).leaves));
}

export interface SolidStyle { color: string; roughness?: number; metalness?: number; opacity?: number }

/** Sight and scope glass drawn by shaders records as tinted glass. */
const GLASS: SolidStyle = { color: "#20343c", roughness: 0.05, metalness: 0.1, opacity: 0.55 };

export function styleOf(material: THREE.Material | THREE.Material[]): SolidStyle {
    const m = Array.isArray(material) ? material[0]! : material;
    if ((m as THREE.ShaderMaterial).isShaderMaterial) return GLASS;
    const std = m as THREE.MeshStandardMaterial;
    const color = std.color instanceof THREE.Color ? "#" + std.color.getHexString() : "#808080";
    return {
        color,
        ...(typeof std.roughness === "number" && { roughness: std.roughness }),
        ...(typeof std.metalness === "number" && { metalness: std.metalness }),
        ...(m.transparent && m.opacity < 1 && { opacity: m.opacity }),
    };
}

export interface RecordedSolid {
    readonly body: string;
    readonly base: BaseSolid;
    /** Solid frame in its body's frame. */
    readonly matrix: THREE.Matrix4;
    /** Solid frame in asset coordinates. */
    readonly world: THREE.Matrix4;
    readonly style: SolidStyle;
    readonly name: string;
    readonly mesh: THREE.Mesh;
}

/** Every recorded solid under `root`, in the frame of the nearest ancestor that is a body. */
export function recordSolids(root: THREE.Object3D, bodies: ReadonlyMap<THREE.Object3D, string>): RecordedSolid[] {
    root.updateMatrixWorld(true);
    const out: RecordedSolid[] = [];
    root.traverseVisible(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        let owner: THREE.Object3D | null = mesh;
        while (owner && !bodies.has(owner)) owner = owner.parent;
        if (!owner) throw new Error(`Mesh "${mesh.name}" is not under a body`);
        const toBody = owner.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
        const style = styleOf(mesh.material);
        asSolids(mesh.geometry).leaves.forEach((leaf, i) => out.push({
            body: bodies.get(owner!)!, base: leaf.base, style, mesh,
            name: mesh.name ? `${mesh.name}_${i}` : `Part_${out.length}`,
            matrix: toBody.clone().multiply(leaf.matrix),
            world: mesh.matrixWorld.clone().multiply(leaf.matrix),
        }));
    });
    return out;
}

export function decompose(matrix: THREE.Matrix4) {
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    matrix.decompose(p, q, s);
    if (Math.abs(s.x - 1) > 1e-6 || Math.abs(s.y - 1) > 1e-6 || Math.abs(s.z - 1) > 1e-6 || matrix.determinant() < 0) {
        throw new RangeError(`Recorded solid has scale [${s.toArray().join(", ")}]; draw its size instead`);
    }
    if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
    return { position: p.toArray() as Vec3, quaternion: q.toArray() as [number, number, number, number] };
}

/** Rounds away float noise so documents stay readable and stable. */
export const fix = (n: number) => {
    const r = Number(n.toFixed(7));
    return Object.is(r, -0) ? 0 : r;
};
