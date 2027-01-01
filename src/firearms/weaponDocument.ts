/**
 * Kolmo's 20 firearms as khr3 CAD schemas.
 *
 * `buildWeaponRig` draws each weapon from recorded CAD solids (`fabrication.ts`). This module reads
 * those solids back per body and writes the document: the receiver, the primary action (`Slide`)
 * and the shotgun's pump as bodies with their joint, mass and sockets.
 *
 * `gripRakeDeg` rotates the grip and the magazine channel about the rake pivot, as the drawing did.
 * The rig is drawn at two rakes, every solid that moves between them must move by that rotation,
 * and those solids are written inside a one-instance radial repeat turned by the rake.
 */
import * as THREE from "three";
import type { KhrCadBodySpec, KhrCadDocument, KhrCadParam, KhrCadSocketSpec, KhrCadSolid } from "@khr3/cad";
import { decompose, fix, recordSolids, type BaseSolid, type RecordedSolid, type SolidStyle, type Vec2, type Vec3 } from "../cad/solidRecorder.ts";
import { createArmoryMaterials } from "./materials.ts";
import type { ModularLoadout, WeaponArchetypeId, WeaponJointSpec } from "./physicsSchema.ts";
import { buildWeaponRig, type BuiltWeaponRig } from "./proceduralGeometry.ts";
import { DEFAULT_LOADOUT, RECEIVER_COLLIDER_SPECS, WEAPON_ARCHETYPES, WEAPON_CATALOG } from "./weaponSpecs.ts";

export const WEAPON_IDS = [...Object.keys(WEAPON_ARCHETYPES), ...WEAPON_CATALOG.map(item => item.id)];

const RAKE_MIN = 8, RAKE_MAX = 18;

/**
 * Where each weapon's barrel stretches. Everything ahead of `split` moves forward with the muzzle and
 * every solid that crosses it lengthens, as a CAD stretch does. `chamber` is where the barrel starts,
 * so the parameter reads as the barrel's length to the muzzle socket. Solids that start ahead of
 * `ride` move with the muzzle even where they reach back past the split, like the RPG's warhead.
 */
interface BarrelStretch { readonly split: number; readonly chamber: number; readonly ride?: number }
function barrelStretch(type: WeaponArchetypeId, loadout: ModularLoadout): BarrelStretch {
    switch (type) {
        case "pistol": return loadout.pistolChassis === "heavy-handcannon" ? { split: 0.1, chamber: 0.077 } : { split: 0.046, chamber: 0.036 };
        case "revolver": return { split: 0.095, chamber: loadout.revolverChassis === "snub-nose" ? 0.044 : 0.052 };
        case "shotgun": return { split: 0.4, chamber: 0.14 };
        case "smg": return loadout.smgChassis === "compact-smg" ? { split: 0.17, chamber: 0.162 } : { split: 0.37, chamber: 0.192 };
        case "bolt-rifle": return { split: 0.47, chamber: 0.174 };
        case "rotary-gl": return { split: 0.305, chamber: 0.184 };
        case "rpg": return { split: 0.3, chamber: -0.45, ride: 0.25 };
    }
}

function loadoutFor(id: string): { type: WeaponArchetypeId; loadout: ModularLoadout } {
    const variant = WEAPON_CATALOG.find(item => item.id === id);
    const type = (variant?.archetypeId ?? id) as WeaponArchetypeId;
    if (!(type in WEAPON_ARCHETYPES)) throw new RangeError(`Unknown firearm "${id}"`);
    return { type, loadout: {
        ...DEFAULT_LOADOUT,
        pistolChassis: "service-9",
        optic: type === "pistol" ? "iron" : DEFAULT_LOADOUT.optic,
        muzzle: type === "pistol" ? "standard" : DEFAULT_LOADOUT.muzzle,
        underbarrel: type === "pistol" ? "none" : DEFAULT_LOADOUT.underbarrel,
        ...variant?.loadoutPatch,
    } };
}

function draw(type: WeaponArchetypeId, loadout: ModularLoadout) {
    const mats = createArmoryMaterials(loadout.finish ?? "parkerized", { useTrimTextures: false });
    const rig = buildWeaponRig(type, loadout, mats);
    rig.root.updateMatrixWorld(true);
    const primary = rig.slideNode ?? rig.chamberNode ?? rig.magNode;
    if (!primary) throw new Error(`Firearm "${type}" has no primary action`);
    const bodies = new Map<THREE.Object3D, string>([[rig.root, "Receiver"], [rig.receiverNode, "Receiver"], [primary, "Slide"]]);
    const pump = type === "shotgun" ? rig.pumpNode : null;
    if (pump) bodies.set(pump, "Pump_Action");
    if (!rig.receiverNode.matrixWorld.equals(new THREE.Matrix4())) throw new Error("The receiver must sit at the asset origin");
    const solids = recordSolids(rig.root, bodies);
    mats.dispose();
    return { rig, primary, pump, solids };
}

const near = (a: THREE.Matrix4, b: THREE.Matrix4) => a.elements.every((v, i) => Math.abs(v - b.elements[i]!) < 1e-7);

// ---------------------------------------------------------------------------------------------
// Solids

const v3 = (v: readonly number[]): Vec3 => [fix(v[0]!), fix(v[1]!), fix(v[2]!)];

function loop(points: readonly Vec2[]): Vec2[] {
    const out: Vec2[] = [];
    for (const p of points) {
        const last = out.at(-1);
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) out.push([fix(p[0]), fix(p[1])]);
    }
    while (out.length > 2 && Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) <= 1e-9) out.pop();
    let area = 0;
    out.forEach(([x, y], i) => { const [u, w] = out[(i + 1) % out.length]!; area += x * w - u * y; });
    return area >= 0 ? out : out.reverse();
}

function styled(style: SolidStyle, name: string) {
    return { name, color: style.color,
        ...(style.roughness !== undefined && { roughness: style.roughness }),
        ...(style.metalness !== undefined && { metalness: style.metalness }),
        ...(style.opacity !== undefined && { opacity: style.opacity }) };
}

/** One recorded solid, placed by `matrix` in its parent frame. */
function solid(base: BaseSolid, matrix: THREE.Matrix4, style: SolidStyle, name: string): KhrCadSolid {
    const look = styled(style, name);
    if (base.kind === "loft") {
        const rings = base.rings.map(ring => ring.map(p => v3(new THREE.Vector3(...p).applyMatrix4(matrix).toArray())));
        return { kind: "loft", rings, ...look };
    }
    if (base.kind === "sweep") {
        const controlPoints = base.points.map(p => v3(new THREE.Vector3(...p).applyMatrix4(matrix).toArray()));
        return { kind: "sweep", section: { kind: "circle", radius: fix(base.radius), segments: base.segments },
            path: { kind: "spline", controlPoints, segments: base.points.length - 1 }, ...look };
    }
    const { position, quaternion } = decompose(matrix);
    const pose = { at: v3(position), ...(Math.abs(quaternion[3] - 1) > 1e-9 && { quat: quaternion.map(fix) as [number, number, number, number] }) };
    switch (base.kind) {
        case "box":
            return { kind: "box", size: v3(base.size), ...(base.borderRadius && { borderRadius: fix(base.borderRadius) }), ...pose, ...look };
        case "cylinder":
            return { kind: "cylinder", height: fix(base.height), radiusBottom: fix(base.radiusBottom), radiusTop: fix(base.radiusTop),
                segments: base.segments, ...pose, ...look };
        case "sphere":
            return { kind: "sphere", radius: fix(base.radius), segments: base.segments, ...pose, ...look };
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

// ---------------------------------------------------------------------------------------------
// The rake

interface Rake { readonly stock: number; readonly pivot: THREE.Vector3; readonly angle: string }

/** Solids that the rake turns, found by drawing the rig a second time at another rake. */
function rakeMoves(stock: ReturnType<typeof draw>, turned: ReturnType<typeof draw>, delta: number, pivot: THREE.Vector3) {
    if (stock.solids.length !== turned.solids.length) throw new Error("The grip rake changed which solids are drawn");
    const turn = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
        .multiply(new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(delta)))
        .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    return stock.solids.map((a, i) => {
        const b = turned.solids[i]!;
        if (a.body !== b.body || a.name !== b.name) throw new Error("The grip rake reordered the drawing");
        if (near(a.world, b.world)) return false;
        if (a.body !== "Receiver" || !near(turn.clone().multiply(a.world), b.world)) {
            throw new Error(`The grip rake moves "${a.name}" other than by turning it about the rake pivot`);
        }
        return true;
    });
}

// ---------------------------------------------------------------------------------------------
// The barrel stretch

type Expr = number | string;
type ExprVec = [Expr, Expr, Expr];

interface Stretch { readonly split: number; readonly ride: number; readonly delta: string }

const plus = (n: number, delta: string, k = 1): string => `${fix(n)}+(${delta})*${k}`;

/** The solid's corners in its own frame, for its extent along the bore. */
function corners(base: BaseSolid): Vec3[] {
    const box = (min: Vec3, max: Vec3) => [0, 1, 2, 3, 4, 5, 6, 7].map(i => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]] as Vec3);
    switch (base.kind) {
        case "box": return box(base.size.map(v => -v / 2) as Vec3, base.size.map(v => v / 2) as Vec3);
        case "cylinder": { const r = Math.max(base.radiusTop, base.radiusBottom); return box([-r, -base.height / 2, -r], [r, base.height / 2, r]); }
        case "sphere": return box([-base.radius, -base.radius, -base.radius], [base.radius, base.radius, base.radius]);
        case "revolve": {
            const r = Math.max(...base.profile.map(p => p[0])), ys = base.profile.map(p => p[1]);
            return box([-r, Math.min(...ys), -r], [r, Math.max(...ys), r]);
        }
        case "profile": {
            const xs = base.outline.map(p => p[0]), ys = base.outline.map(p => p[1]);
            return box([Math.min(...xs), Math.min(...ys), -base.depth / 2], [Math.max(...xs), Math.max(...ys), base.depth / 2]);
        }
        case "loft": return base.rings.flat();
        case "sweep": return base.points;
    }
}

function extentZ(base: BaseSolid, world: THREE.Matrix4) {
    const zs = corners(base).map(p => new THREE.Vector3(...p).applyMatrix4(world).z);
    return [Math.min(...zs), Math.max(...zs)] as const;
}

/** The local axis that lies along the bore, with its sign, or -1 when none does. */
function boreAxis(world: THREE.Matrix4): [number, number] {
    const e = world.elements;
    for (let a = 0; a < 3; a++) {
        const z = e[a * 4 + 2]!;
        if (Math.abs(Math.abs(z) - 1) < 1e-6) return [a, Math.sign(z)];
    }
    return [-1, 0];
}

/** Moves a written solid forward by `k` times the stretch. */
function shifted(solid: KhrCadSolid, delta: string, k = 1): KhrCadSolid {
    const z = (p: readonly (number | string)[]) => [p[0]!, p[1]!, plus(p[2] as number, delta, k)] as ExprVec;
    if (solid.kind === "loft") return { ...solid, rings: solid.rings.map(r => r.map(p => z(p as number[]))) };
    if (solid.kind === "sweep" && solid.path.kind === "spline") return { ...solid, path: { ...solid.path, controlPoints: solid.path.controlPoints.map(p => z(p as number[])) } };
    if ("at" in solid && solid.at) return { ...solid, at: z(solid.at as number[]) } as KhrCadSolid;
    throw new Error(`Cannot move a ${solid.kind} solid`);
}

/** Lengthens a written solid that crosses the split, in the frame `world` places it in. */
function stretched(s: RecordedSolid, solid: KhrCadSolid, st: Stretch, bodyZ: number): KhrCadSolid {
    const delta = st.delta, splitLocal = st.split - bodyZ;
    if (solid.kind === "loft") {
        return { ...solid, rings: solid.rings.map(r => r.map(p => (p[2] as number) > splitLocal ? [p[0]!, p[1]!, plus(p[2] as number, delta)] : p)) };
    }
    if (solid.kind === "sweep" && solid.path.kind === "spline") {
        return { ...solid, path: { ...solid.path, controlPoints: solid.path.controlPoints.map(p => (p[2] as number) > splitLocal ? [p[0]!, p[1]!, plus(p[2] as number, delta)] : p) } };
    }
    const [axis, sign] = boreAxis(s.world);
    const at = (solid as { at?: number[] }).at!;
    if (axis < 0) throw new Error(`"${s.name}" crosses the barrel split at an angle`);
    const centre = at[2]!;
    const grow = (): KhrCadSolid => ({ ...shifted(solid, delta, 0.5) });
    switch (solid.kind) {
        case "box": {
            const size = [...solid.size] as ExprVec;
            size[axis] = plus(size[axis] as number, delta);
            return { ...grow(), size } as KhrCadSolid;
        }
        case "cylinder":
            if (axis !== 1) break;
            return { ...grow(), height: plus(solid.height as number, delta) } as KhrCadSolid;
        case "revolve":
            if (axis !== 1) break;
            return { ...solid, profile: solid.profile.map(([r, y]) => centre + sign * (y as number) > splitLocal ? [r, plus(y as number, delta, sign)] : [r, y]) } as KhrCadSolid;
        case "profile": {
            if (axis === 2) return { ...grow(), depth: plus(solid.depth as number, delta) } as KhrCadSolid;
            const move = (p: readonly unknown[]) => {
                const q = [...p] as [Expr, Expr];
                if (centre + sign * (p[axis] as number) > splitLocal) q[axis] = plus(p[axis] as number, delta, sign);
                return q;
            };
            const profile = solid.profile;
            if (profile.kind === "polygon") return { ...solid, profile: { ...profile, outline: profile.outline.map(move) } } as KhrCadSolid;
            if (profile.kind === "perforated") return { ...solid, profile: { ...profile, outline: profile.outline.map(move), holes: profile.holes.map(h => h.map(move)) } } as KhrCadSolid;
            break;
        }
    }
    throw new Error(`"${s.name}" (${solid.kind}) crosses the barrel split and cannot lengthen`);
}

function placeSolid(s: RecordedSolid, turns: boolean, rake: Rake, st: Stretch, bodyZ: number): KhrCadSolid {
    const [min, max] = extentZ(s.base, s.world);
    if (turns) {
        if (max > st.split + 1e-6) throw new Error(`"${s.name}" turns with the grip and reaches past the barrel split`);
        const fromPivot = new THREE.Matrix4().makeTranslation(-rake.pivot.x, -rake.pivot.y, -rake.pivot.z).multiply(s.matrix);
        return { kind: "repeat", mode: "radial", count: 1, radius: 0, axis: "x", startAngleDeg: rake.angle, alignToAngle: true,
            at: v3(rake.pivot.toArray()), solid: solid(s.base, fromPivot, s.style, s.name) };
    }
    const written = solid(s.base, s.matrix, s.style, s.name);
    if (max <= st.split + 1e-6) return written;
    if (min >= Math.min(st.split, st.ride) - 1e-6) return shifted(written, st.delta);
    return stretched(s, written, st, bodyZ);
}

/** A point the rake turns, as expressions of `gripRakeDeg`. */
function turnedPoint(p: THREE.Vector3, rake: Rake): [string | number, string | number, string | number] {
    const dy = fix(p.y - rake.pivot.y), dz = fix(p.z - rake.pivot.z);
    const c = `cos(${rake.angle})`, s = `sin(${rake.angle})`;
    return [fix(p.x), `${fix(rake.pivot.y)}+m(${dy})*${c}-m(${dz})*${s}`, `${fix(rake.pivot.z)}+m(${dy})*${s}+m(${dz})*${c}`];
}

// ---------------------------------------------------------------------------------------------
// Sockets, joints and bodies

function worldPose(node: THREE.Object3D) {
    const p = new THREE.Vector3(), q = new THREE.Quaternion();
    node.getWorldPosition(p);
    node.getWorldQuaternion(q).normalize();
    return { p, q };
}

function socketNodes(rig: BuiltWeaponRig, type: WeaponArchetypeId) {
    const scene = rig.root;
    const hand = rig.socketNodes.Socket_Hand_R ?? rig.socketNodes.Socket_Grip_Primary ?? rig.ikNodes.IK_Palm_Primary;
    const muzzle = rig.socketNodes.Socket_Muzzle ?? rig.ikNodes.Socket_Muzzle;
    const eject = rig.socketNodes.Socket_Eject ?? rig.ikNodes.Socket_Eject;
    const onPump = type === "shotgun" && rig.pumpNode;
    const out: [string, THREE.Object3D | null | undefined, string][] = [
        ["Socket_Hand_R", hand, "Receiver"],
        ["Socket_Grip_Primary", rig.socketNodes.Socket_Grip_Primary ?? hand, "Receiver"],
        ["Socket_Muzzle", muzzle, "Receiver"],
        ["Socket_AdsEye", rig.adsEyeAnchor ?? scene.getObjectByName("Socket_AdsEye"), "Receiver"],
        ["Socket_Eject", eject, "Receiver"],
        ["Socket_Optic_Rail", rig.socketNodes.Socket_Optic_Rail, "Receiver"],
        ["Socket_Underbarrel", rig.socketNodes.Socket_Underbarrel, "Receiver"],
        ["Socket_Magazine", rig.socketNodes.Socket_Magazine, "Receiver"],
        ["Socket_Handguard_L", rig.socketNodes.Socket_Handguard_L, onPump ? "Pump_Action" : "Receiver"],
        ["Socket_LaserEmitter", rig.socketNodes.Socket_LaserEmitter, "Receiver"],
    ];
    for (const [id, node] of Object.entries(rig.ikNodes)) {
        if (!out.some(([name, n]) => name === id && n)) out.push([id, node, onPump && id === "IK_Palm_Forend" ? "Pump_Action" : "Receiver"]);
    }
    return out.filter((entry): entry is [string, THREE.Object3D, string] => !!entry[1]);
}

/** The hand and muzzle sockets carry the shared socket ids that hands and effects look up. */
const SOCKET_IDS: Record<string, string> = { Socket_Hand_R: "grip_primary", Socket_Muzzle: "muzzle" };

function joint(spec: WeaponJointSpec, pivot: ExprVec) {
    const axis: Vec3 = spec.axis[0] === 0 ? [1, 0, 0] : spec.axis[0] === 1 ? [0, 1, 0] : [0, 0, 1];
    return {
        parent: "Receiver", kind: spec.jointType,
        anchor: { worldPivot: pivot, worldAxis: axis },
        range: [spec.limits.min, spec.limits.max] as [number, number],
        enableCollision: false,
        drive: { mode: spec.drive.mode, positionTarget: spec.drive.positionTarget, velocityTarget: spec.drive.velocityTarget,
            stiffness: spec.drive.stiffness, damping: spec.drive.damping },
    } as const;
}

export function weaponDocument(id: string): KhrCadDocument {
    const { type, loadout } = loadoutFor(id);
    const cfg = WEAPON_ARCHETYPES[type];
    const stockRake = THREE.MathUtils.clamp(loadout.gripRakeDeg ?? 11, RAKE_MIN, RAKE_MAX);
    const stock = draw(type, { ...loadout, gripRakeDeg: stockRake });
    const delta = stockRake + 2 <= RAKE_MAX ? 2 : -2;
    const turned = draw(type, { ...loadout, gripRakeDeg: stockRake + delta });
    const pivotNode = stock.rig.root.getObjectByName("Grip_RakePivot");
    if (!pivotNode) throw new Error(`Firearm "${id}" has no grip rake pivot`);
    const rake: Rake = { stock: stockRake, pivot: pivotNode.getWorldPosition(new THREE.Vector3()), angle: `gripRakeDeg-deg(${stockRake})` };
    const turns = rakeMoves(stock, turned, delta, rake.pivot);

    // The barrel stretch, measured from the muzzle socket.
    const barrel = barrelStretch(type, loadout);
    const muzzleNode = stock.rig.socketNodes.Socket_Muzzle ?? stock.rig.ikNodes.Socket_Muzzle;
    if (!muzzleNode) throw new Error(`Firearm "${id}" has no muzzle socket`);
    const muzzle = worldPose(muzzleNode).p;
    const barrelLength = fix(muzzle.z - barrel.chamber);
    const st: Stretch = { split: barrel.split, ride: barrel.ride ?? barrel.split, delta: `barrelLengthM-${barrelLength}` };
    const ahead = (z: number, local: Expr): Expr => z > st.split + 1e-6 ? plus(local as number, st.delta) : local;

    // Sockets follow the rake when the second drawing moved them by it, and the muzzle when ahead of the split.
    const stockSockets = socketNodes(stock.rig, type), turnedSockets = socketNodes(turned.rig, type);
    const sockets = new Map<string, KhrCadSocketSpec[]>();
    stockSockets.forEach(([name, node, body], i) => {
        const { p, q } = worldPose(node);
        const moved = worldPose(turnedSockets[i]![1]).p;
        const bodyNode = body === "Pump_Action" ? stock.pump! : stock.rig.receiverNode;
        const local = bodyNode.worldToLocal(p.clone());
        const bodyQuat = bodyNode.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q);
        const turnsWithGrip = moved.distanceTo(p) > 1e-9;
        if (turnsWithGrip && (body !== "Receiver" || p.z > st.split)) throw new Error(`Socket "${name}" turns with the grip off the receiver`);
        const at: ExprVec = turnsWithGrip ? turnedPoint(local, rake) : [fix(local.x), fix(local.y), ahead(p.z, fix(local.z))];
        const alias = SOCKET_IDS[name];
        const list = sockets.get(body) ?? [];
        list.push({ id: name, at, ...(alias && { extras: { socketId: alias } }), ...(Math.abs(bodyQuat.w) < 1 - 1e-9 && { quat: bodyQuat.toArray().map(fix) as [number, number, number, number] }) });
        sockets.set(body, list);
    });

    const slideSpec = cfg.joints.find(j => j.semanticRole === "slide_blowback")
        ?? cfg.joints.find(j => j.semanticRole === "chamber_breech") ?? cfg.joints[0]!;
    const pumpSpec = cfg.joints.find(j => j.semanticRole === "pump_action");
    const bodyPose = (node: THREE.Object3D) => {
        const { p, q } = worldPose(node);
        if (Math.abs(q.w) < 1 - 1e-9) throw new Error(`Body "${node.name}" is turned; its solids cannot stretch along the bore`);
        return { at: v3(p.toArray()) };
    };
    const nodeOf = (body: string) => body === "Slide" ? stock.primary : body === "Pump_Action" ? stock.pump! : stock.rig.receiverNode;
    const solidsOf = (body: string) => {
        const bodyZ = worldPose(nodeOf(body)).p.z;
        return stock.solids.flatMap((s, i) => s.body === body ? [placeSolid(s, turns[i]!, rake, st, bodyZ)] : []);
    };
    const pivotOf = (node: THREE.Object3D) => {
        const p = worldPose(node).p;
        return [fix(p.x), fix(p.y), ahead(p.z, fix(p.z))] as ExprVec;
    };
    const bodies: KhrCadBodySpec[] = [
        { id: "Receiver", motion: { mass: `kg(${RECEIVER_COLLIDER_SPECS[type].massKg})` }, colliderMaterial: { friction: 0.6, restitution: 0.1 },
            solids: solidsOf("Receiver"), sockets: sockets.get("Receiver") ?? [], extras: { role: "receiver" } },
        { id: "Slide", ...bodyPose(stock.primary), motion: { mass: `kg(${slideSpec.massKg})` }, colliderMaterial: { friction: 0.42, restitution: 0.15 },
            solids: solidsOf("Slide"), sockets: sockets.get("Slide") ?? [], joint: joint(slideSpec, pivotOf(stock.primary)), extras: { role: "slide" } },
    ];
    if (stock.pump && pumpSpec) {
        bodies.push({ id: "Pump_Action", ...bodyPose(stock.pump), motion: { mass: `kg(${pumpSpec.massKg})` },
            colliderMaterial: { friction: 0.42, restitution: 0.15 }, solids: solidsOf("Pump_Action"),
            sockets: sockets.get("Pump_Action") ?? [], joint: joint(pumpSpec, pivotOf(stock.pump)), extras: { role: "pump_action" } });
    }

    // A shorter barrel may pull no stretched edge back across the split.
    const reach = Math.min(...stock.solids.flatMap((s, i) => {
        if (turns[i]) return [];
        const [min, max] = extentZ(s.base, s.world);
        if (max <= st.split + 1e-6 || min >= Math.min(st.split, st.ride) - 1e-6) return [];
        const pts = s.base.kind === "box" || s.base.kind === "cylinder" || s.base.kind === "sphere" ? [max]
            : corners(s.base).map(p => new THREE.Vector3(...p).applyMatrix4(s.world).z);
        const poly = s.base.kind === "profile" ? [...s.base.outline, ...s.base.holes.flat()].map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(s.world).z)
            : s.base.kind === "revolve" ? s.base.profile.map(([, y]) => new THREE.Vector3(0, y, 0).applyMatrix4(s.world).z) : pts;
        return poly.filter(z => z > st.split + 1e-6).map(z => z - st.split);
    }));

    // The rake handle sits 0.1 m down the grip from the pivot and leaves along the arc's tangent.
    const gripEnd = new THREE.Vector3(0, -0.1, 0).applyMatrix4(pivotNode.matrixWorld);
    const lever = gripEnd.clone().sub(rake.pivot);
    const rakeTangent = v3(new THREE.Vector3(1, 0, 0).cross(lever).multiplyScalar(Math.PI / 180).toArray());
    const alongRake = (n: number, k: number) => `${fix(n)}+m(${k})*(${rake.angle})/deg(1)`;
    const params: KhrCadParam[] = [
        { id: "gripRakeDeg", label: "Grip rake", unit: "deg", default: stockRake, min: RAKE_MIN, max: RAKE_MAX, step: 0.5,
            handle: { position: [fix(gripEnd.x), alongRake(gripEnd.y, rakeTangent[1]), alongRake(gripEnd.z, rakeTangent[2])], tangent: rakeTangent } },
        { id: "barrelLengthM", label: "Barrel length", unit: "m", default: barrelLength,
            min: fix(Math.max(barrelLength * 0.6, barrelLength - 0.9 * reach)), max: fix(barrelLength * 1.6), step: 0.001,
            handle: { position: [fix(muzzle.x), fix(muzzle.y), plus(muzzle.z, st.delta)], tangent: [0, 0, 1] } },
    ];
    return {
        name: WEAPON_CATALOG.find(item => item.id === id)?.name ?? cfg.name,
        units: "m",
        params,
        bodies,
        extras: { kolmoFirearm: { id, archetype: type, loadout } },
    };
}

export const WEAPON_DOCUMENTS: Readonly<Record<string, KhrCadDocument>> = Object.fromEntries(WEAPON_IDS.map(id => [id, weaponDocument(id)]));
