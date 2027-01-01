/**
 * Writes recorded solids (`solidRecorder.ts`) as khr3 CAD document solids.
 *
 * Numbers are rounded to 0.1 µm so documents stay stable. A shell becomes a document surface and
 * the panel that thickens it, because khr3 panels read their surface from the document.
 */
import * as THREE from "three";
import type { KhrCadSolid, KhrCadSurfaceSpec } from "@khr3/cad";
import { decompose, fix, type BaseSolid, type SolidStyle, type Vec2, type Vec3 } from "./solidRecorder.ts";

export const v3 = (v: readonly number[]): Vec3 => [fix(v[0]!), fix(v[1]!), fix(v[2]!)];

/** A closed outline without repeated points, counter-clockwise. */
export function loop(points: readonly Vec2[]): Vec2[] {
    const out: Vec2[] = [];
    for (const p of points) {
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new RangeError("An outline point is not a number");
        const last = out.at(-1);
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) out.push([fix(p[0]), fix(p[1])]);
    }
    while (out.length > 2 && Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) <= 1e-9) out.pop();
    let area = 0;
    out.forEach(([x, y], i) => { const [u, w] = out[(i + 1) % out.length]!; area += x * w - u * y; });
    return area >= 0 ? out : out.reverse();
}

export function styled(style: SolidStyle, name: string) {
    return { name, color: style.color,
        ...(style.roughness !== undefined && { roughness: style.roughness }),
        ...(style.metalness !== undefined && { metalness: style.metalness }),
        ...(style.opacity !== undefined && { opacity: style.opacity }) };
}

export interface WriteOptions {
    /** Box and cylinder solids can be drawn without a collider. */
    readonly collider?: boolean;
    /** Where shells keep their surfaces, in asset coordinates. */
    readonly surfaces?: Record<string, KhrCadSurfaceSpec>;
    /** The solid's frame in asset coordinates, which shells need. */
    readonly world?: THREE.Matrix4;
}

/** One recorded solid, placed by `matrix` in its parent frame. */
export function writeSolid(base: BaseSolid, matrix: THREE.Matrix4, style: SolidStyle, name: string, options: WriteOptions = {}): KhrCadSolid {
    const look = styled(style, name);
    const noCollider = options.collider === false ? { collider: false } : {};
    if (base.kind === "loft") {
        const rings = base.rings.map(ring => ring.map(p => v3(new THREE.Vector3(...p).applyMatrix4(matrix).toArray())));
        return { kind: "loft", rings, ...look };
    }
    if (base.kind === "sweep") {
        const controlPoints = base.points.map(p => v3(new THREE.Vector3(...p).applyMatrix4(matrix).toArray()));
        return { kind: "sweep", section: { kind: "circle", radius: fix(base.radius), segments: base.radial ?? 8 },
            path: { kind: "spline", controlPoints, segments: base.segments, ...(base.closed && { closed: true }) },
            ...(base.closed && { closed: true }), colliderMode: base.collider, ...look };
    }
    if (base.kind === "shell") {
        if (!options.surfaces || !options.world) throw new Error(`Shell "${name}" needs a document surface`);
        if (options.surfaces[name]) throw new Error(`Duplicate shell "${name}"`);
        options.surfaces[name] = {
            positions: base.positions.map(p => v3(new THREE.Vector3(...p).applyMatrix4(options.world!).toArray())),
            triangles: base.triangles.map(t => [...t] as [number, number, number]),
            faceTags: base.triangles.map(() => "shell"),
        };
        return { kind: "panel", surface: name, tag: "shell", thickness: fix(base.thickness), ...look };
    }
    if (base.kind === "panel") return { kind: "panel", surface: base.surface, tag: base.tag, thickness: fix(base.thickness), ...look };
    const { position, quaternion } = decompose(matrix);
    const pose = { at: v3(position), ...(Math.abs(quaternion[3] - 1) > 1e-9 && { quat: quaternion.map(fix) as [number, number, number, number] }) };
    switch (base.kind) {
        case "box":
            return { kind: "box", size: v3(base.size), ...(base.borderRadius && { borderRadius: fix(base.borderRadius) }), ...pose, ...look, ...noCollider };
        case "cylinder":
            return { kind: "cylinder", height: fix(base.height), radiusBottom: fix(base.radiusBottom), radiusTop: fix(base.radiusTop),
                segments: base.segments, ...pose, ...look, ...noCollider };
        case "sphere":
            return { kind: "sphere", radius: fix(base.radius), segments: base.segments, ...pose, ...look, ...noCollider };
        case "revolve":
            return { kind: "revolve", profile: base.profile.map(([r, y]) => [fix(r), fix(y)] as Vec2), segments: base.segments, ...pose, ...look };
        case "profile": {
            const outline = loop(base.outline);
            const holes = base.holes.map(h => loop(h).reverse());
            return { kind: "profile", depth: fix(base.depth), ...pose, ...look,
                profile: holes.length ? { kind: "perforated", outline, holes } : { kind: "polygon", outline } };
        }
    }
}
