import React, { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { SIDE_METERS, STORY_METERS, type Building } from "@khr3/c12";
import { bindPieceHit } from "./pieceHits.ts";
import * as THREE from "three";
import { ConvexHullCollider, CuboidCollider, RigidBody, useRapier, type RapierRigidBody } from "@pinkaphant/react-three-rapier";
import type RAPIER from "@pinkaphant/rapier3d-simd-compat";
import { isLiveRapierBody } from "@khr3/r3f/assembly";
import {
    C12_PHYSICS_SPEC,
    FOUNDATION_PLINTH_DEPTH_M,
    buildInteriorModuleStaticGeo,
    createC12MaterialLibrary,
    createPlacedPanelLeafGeo,
    createParametricCutoutWallGeo,
    createRoofGeo,
    createC12GeometryLibrary,
    createRgb555CadMaterial,
    planC12Interiors,
    type C12SkinThemeId,
    type HousePiece,
    type InteriorModuleKind,
    type InteriorStyleId,
    type PlannedInteriorCell,
    type WallOpeningSpec,
} from "./buildings/index.ts";
import { usePlay, useStrictModeDispose } from "./playContext.ts";
import {
    C12_DOOR_OPENING_HEIGHT,
    C12_DOOR_OPENING_WIDTH,
    C12_WINDOW_HEIGHT,
    C12_WINDOW_SILL_Y,
    C12_WINDOW_WIDTH,
    createC12TrianglePrismPoints,
    createC12WindowGlassGeometry,
    type KolmoC12Batch,
    type KolmoC12PieceKind,
} from "./buildings/placement.ts";

const NOOP_RAYCAST = (): null => null;
const _stairEuler = new THREE.Euler();
const _furnDummy = new THREE.Object3D();

const FOUNDATION_TRI_PRISM_ARGS: [Float32Array] = [createC12TrianglePrismPoints(-FOUNDATION_PLINTH_DEPTH_M, 0.0)];
const FLOOR_TRI_PRISM_ARGS: [Float32Array] = [createC12TrianglePrismPoints(-0.14, 0.0)];
const ROOF_TRI_PRISM_ARGS: [Float32Array] = [createC12TrianglePrismPoints(0, 0.28)];

const WINDOW_WALL_OPENING: WallOpeningSpec = {
    widthM: C12_WINDOW_WIDTH,
    heightM: C12_WINDOW_HEIGHT,
    sillM: C12_WINDOW_SILL_Y,
    panelMode: "open",
};

const DOOR_OPENING: WallOpeningSpec = {
    widthM: C12_DOOR_OPENING_WIDTH,
    heightM: C12_DOOR_OPENING_HEIGHT,
    sillM: 0,
    panelMode: "hinged",
};

const C12_FACADE_TINTS = [
    new THREE.Color("#ffffff"),
    new THREE.Color("#f7efe2"),
    new THREE.Color("#eef3f8"),
    new THREE.Color("#f2e4d1"),
    new THREE.Color("#e8eef5"),
];

export function createSettlementGeometryLibrary(themeId: C12SkinThemeId = "rambler"): Record<KolmoC12PieceKind, THREE.BufferGeometry> {
    const lib = createC12GeometryLibrary(DOOR_OPENING, themeId);
    // Replace solid Wall with punched-window CAD wall so every house has real 3D casement apertures looking into furnished rooms!
    lib.Wall.dispose();
    lib.Wall = createParametricCutoutWallGeo(WINDOW_WALL_OPENING, themeId);
    lib.Doorway.dispose();
    lib.Doorway = createParametricCutoutWallGeo(DOOR_OPENING, themeId);
    lib.DoorLeaf.dispose();
    lib.DoorLeaf = createPlacedPanelLeafGeo(DOOR_OPENING, themeId);
    lib.Roof.dispose();
    lib.Roof = createRoofGeo("Roof", "gable", themeId);
    return lib;
}

interface SharedSettlementThemeAssets {
    readonly themeId: C12SkinThemeId;
    readonly geos: Record<KolmoC12PieceKind, THREE.BufferGeometry>;
    readonly mats: Record<KolmoC12PieceKind, THREE.MeshStandardMaterial>;
    readonly glassGeo: THREE.BufferGeometry;
    refCount: number;
}

const settlementThemeCache = new Map<C12SkinThemeId, SharedSettlementThemeAssets>();

function acquireSettlementThemeAssets(themeId: C12SkinThemeId): SharedSettlementThemeAssets {
    let entry = settlementThemeCache.get(themeId);
    if (!entry) {
        entry = {
            themeId,
            geos: createSettlementGeometryLibrary(themeId),
            mats: createC12MaterialLibrary(themeId),
            glassGeo: createC12WindowGlassGeometry(),
            refCount: 0,
        };
        settlementThemeCache.set(themeId, entry);
    }
    return entry;
}

function releaseSettlementThemeAssets(entry: SharedSettlementThemeAssets): void {
    if (entry.refCount > 0) return;
    if (settlementThemeCache.get(entry.themeId) === entry) {
        settlementThemeCache.delete(entry.themeId);
    }
    for (const g of Object.values(entry.geos)) g.dispose();
    for (const m of Object.values(entry.mats)) m.dispose();
    entry.glassGeo.dispose();
}

function useSharedSettlementThemeAssets(themeId: C12SkinThemeId): SharedSettlementThemeAssets {
    const assets = useMemo(() => acquireSettlementThemeAssets(themeId), [themeId]);
    // React may discard render attempts. Retain only once a consumer commits.
    useLayoutEffect(()=>{
        assets.refCount++;
        return ()=>{
            assets.refCount--;
            setTimeout(()=>{if(assets.refCount===0 && settlementThemeCache.get(themeId)===assets)
                releaseSettlementThemeAssets(assets);},0);
        };
    },[assets,themeId]);
    return assets;
}

export function C12HingedDoorLeaf({
    pos,
    rotY,
    geometry,
    material,
    onCollider,broken=false,
}: {
    readonly broken?:boolean;
    readonly onCollider?: (collider: object | null) => void;
    readonly pos: [number, number, number];
    readonly rotY: number;
    readonly geometry: THREE.BufferGeometry;
    readonly material?: THREE.Material;
}): React.JSX.Element {
    const { rapier, world: rapierWorld } = useRapier();
    const frameRef = useRef<RapierRigidBody | null>(null);
    const leafRef = useRef<RapierRigidBody | null>(null);
    const leafW = C12_DOOR_OPENING_WIDTH - 0.03;
    const leafH = C12_DOOR_OPENING_HEIGHT - 0.03;
    const hingeX = -leafW * 0.5;
    const px = pos[0];
    const py = pos[1];
    const pz = pos[2];
    const doorPos = useMemo<[number, number, number]>(() => [px, py, pz], [px, py, pz]);
    const doorRot = useMemo<[number, number, number]>(() => [0, rotY, 0], [rotY]);
    const colliderArgs = useMemo<[number, number, number]>(() => [leafW * 0.5, leafH * 0.5, 0.024], [leafW, leafH]);
    const colliderPos = useMemo<[number, number, number]>(() => [0, 0.015 + leafH * 0.5, 0], [leafH]);
    const fallbackMat = useMemo(
        () => (material ? null : createRgb555CadMaterial({ roughness: 0.54, metalness: 0.12, inkStrength: 0.28 })),
        [material],
    );
    useStrictModeDispose(fallbackMat, (m) => m.dispose());

    useEffect(() => {
        if(broken) return;
        const anchorBody = frameRef.current;
        const doorBody = leafRef.current;
        if (
            !anchorBody ||
            !doorBody ||
            !isLiveRapierBody(rapierWorld, anchorBody) ||
            !isLiveRapierBody(rapierWorld, doorBody)
        ) {
            return;
        }
        const data = rapier.JointData.revolute(
            { x: hingeX, y: 1.05, z: 0 },
            { x: hingeX, y: 1.05, z: 0 },
            { x: 0, y: 1, z: 0 },
        );
        data.limitsEnabled = true;
        data.limits = [-1.52, 1.52];
        const joint = rapierWorld.createImpulseJoint(data, anchorBody, doorBody, true);
        joint.setContactsEnabled(false);
        (joint as RAPIER.UnitImpulseJoint).configureMotorPosition(0, 28, 10);
        return () => {
            if (rapierWorld.impulseJoints.contains(joint.handle)) rapierWorld.removeImpulseJoint(joint, true);
        };
    }, [rapier, rapierWorld, hingeX,broken]);

    return (
        <group>
            <RigidBody ref={frameRef} type="fixed" colliders={false} position={doorPos} rotation={doorRot} />
            <RigidBody
                ref={leafRef} name="C12 hinge"
                type="dynamic"
                colliders={false}
                position={doorPos}
                rotation={doorRot}
                linearDamping={0.8}
                angularDamping={3.2}
                additionalSolverIterations={4}
                canSleep
            >
                <CuboidCollider ref={onCollider} args={colliderArgs} position={colliderPos} mass={12} />
                <mesh
                    name="C12 leaf" userData={{broken}} geometry={geometry}
                    material={material ?? fallbackMat ?? undefined}
                    dispose={null}
                    castShadow
                    receiveShadow
                />
            </RigidBody>
        </group>
    );
}

function renderC12PieceCollider(kind: KolmoC12PieceKind, pos: [number, number, number], rotY: number, key: React.Key, onCollider?: (collider: object | null) => void): React.ReactNode {
    if (kind === "Street" || kind === "DoorLeaf") return null;
    if (kind === "FoundationTriangle" || kind === "FloorTriangle" || kind === "RoofTriangle") {
        const prismArgs =
            kind === "FoundationTriangle"
                ? FOUNDATION_TRI_PRISM_ARGS
                : kind === "FloorTriangle"
                  ? FLOOR_TRI_PRISM_ARGS
                  : ROOF_TRI_PRISM_ARGS;
        return (
            <ConvexHullCollider ref={onCollider}
                key={key}
                args={prismArgs}
                position={pos}
                rotation={[0, rotY, 0]}
            />
        );
    }
    if (kind === "Wall") {
        const pierW = (SIDE_METERS - C12_WINDOW_WIDTH) * 0.5;
        const pierDx = C12_WINDOW_WIDTH * 0.5 + pierW * 0.5;
        const sillH = C12_WINDOW_SILL_Y;
        const lintelY0 = C12_WINDOW_SILL_Y + C12_WINDOW_HEIGHT;
        const lintelH = STORY_METERS - lintelY0;
        const cs = Math.cos(rotY);
        const sn = Math.sin(rotY);
        return (
            <React.Fragment key={key}>
                <CuboidCollider ref={onCollider}
                    args={[pierW * 0.5, STORY_METERS * 0.5, 0.06]}
                    position={[pos[0] - pierDx * cs, pos[1] + STORY_METERS * 0.5, pos[2] + pierDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider ref={onCollider}
                    args={[pierW * 0.5, STORY_METERS * 0.5, 0.06]}
                    position={[pos[0] + pierDx * cs, pos[1] + STORY_METERS * 0.5, pos[2] - pierDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider ref={onCollider}
                    args={[C12_WINDOW_WIDTH * 0.5, sillH * 0.5, 0.06]}
                    position={[pos[0], pos[1] + sillH * 0.5, pos[2]]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider ref={onCollider}
                    args={[C12_WINDOW_WIDTH * 0.5, lintelH * 0.5, 0.06]}
                    position={[pos[0], pos[1] + lintelY0 + lintelH * 0.5, pos[2]]}
                    rotation={[0, rotY, 0]}
                />
            </React.Fragment>
        );
    }
    if (kind === "Doorway") {
        const doorSideW = (SIDE_METERS - C12_DOOR_OPENING_WIDTH) * 0.5;
        const doorDx = C12_DOOR_OPENING_WIDTH * 0.5 + doorSideW * 0.5;
        const doorLintelH = STORY_METERS - C12_DOOR_OPENING_HEIGHT;
        const cs = Math.cos(rotY);
        const sn = Math.sin(rotY);
        return (
            <React.Fragment key={key}>
                <CuboidCollider ref={onCollider}
                    args={[doorSideW * 0.5, STORY_METERS * 0.5, 0.06]}
                    position={[pos[0] - doorDx * cs, pos[1] + STORY_METERS * 0.5, pos[2] + doorDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider ref={onCollider}
                    args={[doorSideW * 0.5, STORY_METERS * 0.5, 0.06]}
                    position={[pos[0] + doorDx * cs, pos[1] + STORY_METERS * 0.5, pos[2] - doorDx * sn]}
                    rotation={[0, rotY, 0]}
                />
                <CuboidCollider ref={onCollider}
                    args={[C12_DOOR_OPENING_WIDTH * 0.5, doorLintelH * 0.5, 0.06]}
                    position={[pos[0], pos[1] + C12_DOOR_OPENING_HEIGHT + doorLintelH * 0.5, pos[2]]}
                    rotation={[0, rotY, 0]}
                />
            </React.Fragment>
        );
    }
    if (kind === "Stairs") {
        const st = C12_PHYSICS_SPEC.stairs;
        const cs = Math.cos(rotY);
        const sn = Math.sin(rotY);
        _stairEuler.set(st.rampSlopeRad, rotY, 0, "YXZ").reorder("XYZ");
        return (
            <React.Fragment key={key}>
                <CuboidCollider ref={onCollider}
                    args={[st.widthM * 0.5, st.rampThicknessM * 0.5, st.rampLengthM * 0.5]}
                    position={[pos[0] + st.offsetXM * cs, pos[1] + st.rampCenterYM, pos[2] - st.offsetXM * sn]}
                    rotation={[_stairEuler.x, _stairEuler.y, _stairEuler.z]}
                />
                <CuboidCollider ref={onCollider}
                    args={[st.landingWidthM * 0.5, 0.07, SIDE_METERS * 0.5]}
                    position={[pos[0] + st.landingOffsetXM * cs, pos[1] - 0.07, pos[2] - st.landingOffsetXM * sn]}
                    rotation={[0, rotY, 0]}
                />
            </React.Fragment>
        );
    }
    const halfY = kind === "FoundationSquare" ? FOUNDATION_PLINTH_DEPTH_M * 0.5 : kind === "Floor" ? 0.07 : 0.09;
    const offY = kind === "FoundationSquare" ? -FOUNDATION_PLINTH_DEPTH_M * 0.5 : kind === "Floor" ? -0.07 : 0.09;
    return (
        <CuboidCollider ref={onCollider}
            key={key}
            args={[SIDE_METERS * 0.5, halfY, SIDE_METERS * 0.5]}
            position={[pos[0], pos[1] + offY, pos[2]]}
            rotation={[0, rotY, 0]}
        />
    );
}

export function C12SinglePiece({
    kind,
    position,
    yawStep,
    skinTheme = "rambler",
}: {
    readonly kind: KolmoC12PieceKind;
    readonly position: [number, number, number];
    readonly yawStep: number;
    readonly skinTheme?: C12SkinThemeId;
}): React.JSX.Element {
    const { geos, mats, glassGeo } = useSharedSettlementThemeAssets(skinTheme);
    const px = position[0];
    const py = position[1];
    const pz = position[2];
    const piecePos = useMemo<[number, number, number]>(() => [px, py, pz], [px, py, pz]);
    const rotY = (yawStep * Math.PI) / 6;
    const pieceRot = useMemo<[number, number, number]>(() => [0, rotY, 0], [rotY]);

    if (kind === "DoorLeaf") {
        return <C12HingedDoorLeaf pos={piecePos} rotY={rotY} geometry={geos.DoorLeaf} material={mats.DoorLeaf} />;
    }

    return (
        <group>
            <mesh
                geometry={geos[kind]}
                material={mats[kind]}
                position={piecePos}
                rotation={pieceRot}
                dispose={null}
                castShadow
                receiveShadow
            />
            {kind === "Wall" ? (
                <mesh geometry={glassGeo} position={piecePos} rotation={pieceRot} dispose={null}>
                    <meshStandardMaterial
                        color="#79c4da"
                        transparent
                        opacity={0.37}
                        roughness={0.08}
                        metalness={0.18}
                        depthWrite={false}
                    />
                </mesh>
            ) : null}
            {kind !== "Street" ? (
                <RigidBody type="fixed" colliders={false} friction={0.85}>
                    {renderC12PieceCollider(kind, piecePos, rotY, 0)}
                </RigidBody>
            ) : null}
            {kind === "Doorway" ? (
                <C12HingedDoorLeaf pos={piecePos} rotY={rotY} geometry={geos.DoorLeaf} material={mats.DoorLeaf} />
            ) : null}
        </group>
    );
}

function C12BatchMesh({
    batch,
    geometry,
    material,
    glassGeometry,
    hingedDoors,
    visualOnly,
    onPieceHit,damage,onImpact,
}: {
    readonly onPieceHit?:(id:string)=>void;
    readonly damage?:ReadonlySet<string>;
    readonly onImpact?:(id:string,impulse:number)=>void;
    readonly batch: KolmoC12Batch;
    readonly geometry: THREE.BufferGeometry;
    readonly material: THREE.MeshStandardMaterial;
    readonly glassGeometry: THREE.BufferGeometry | null;
    readonly hingedDoors: boolean;
    readonly visualOnly: boolean;
}): React.JSX.Element | null {
    const meshRef = useRef<THREE.InstancedMesh | null>(null);
    const glassMeshRef = useRef<THREE.InstancedMesh | null>(null);
    const pieceId = (idx: number) => batch.pieceIds?.[idx];
    const colliderRef = (idx: number) => bindPieceHit(pieceId(idx), onPieceHit);
    const tintable = batch.kind === "Wall" || batch.kind === "Doorway";

    const poses = useMemo(() => {
        if (visualOnly || batch.kind === "Street" || (batch.kind === "DoorLeaf" && !hingedDoors)) return [];
        const items: Array<{ pos: [number, number, number]; rotY: number }> = [];
        const m = batch.matrices;
        for (let i = 0; i < batch.count; i++) {
            const o = i * 16;
            items.push({
                pos: [m[o + 12]!, m[o + 13]!, m[o + 14]!],
                rotY: Math.atan2(m[o + 8]!, m[o + 10]!),
            });
        }
        return items;
    }, [batch, hingedDoors, visualOnly]);

    useLayoutEffect(() => {
        if (batch.kind === "DoorLeaf" || batch.kind === "Street") return;
        const mesh = meshRef.current;
        if (!mesh) return;
        mesh.count = batch.count;
        mesh.instanceMatrix = new THREE.InstancedBufferAttribute(batch.matrices, 16);
        mesh.instanceMatrix.needsUpdate = true;

        if (tintable && batch.count > 0) {
            const colors = new Float32Array(batch.count * 3);
            const m = batch.matrices;
            for (let i = 0; i < batch.count; i++) {
                const o = i * 16;
                const bx = Math.round(m[o + 12]! / 12);
                const bz = Math.round(m[o + 14]! / 12);
                const h = Math.abs((Math.imul(bx, 73856093) ^ Math.imul(bz, 19349663)) | 0);
                const col = C12_FACADE_TINTS[h % C12_FACADE_TINTS.length]!;
                colors[i * 3] = col.r;
                colors[i * 3 + 1] = col.g;
                colors[i * 3 + 2] = col.b;
            }
            mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
            mesh.instanceColor.needsUpdate = true;
        }
        mesh.computeBoundingSphere();

        const glassMesh = glassMeshRef.current;
        if (glassMesh) {
            const panes=batch.matrices.slice();
            let count=0;
            for(let i=0;i<batch.count;i++) {
                if(damage?.has(batch.pieceIds?.[i]??"")) continue;
                panes.copyWithin(count++*16,i*16,i*16+16);
            }
            glassMesh.count = count;
            glassMesh.instanceMatrix = new THREE.InstancedBufferAttribute(panes, 16);
            glassMesh.instanceMatrix.needsUpdate = true;
            glassMesh.computeBoundingSphere();
        }
    }, [batch, tintable,damage]);

    // Omit detached floating `Street` paver slabs off to the side of spline roads
    if (batch.kind === "Street") {
        return null;
    }

    if (batch.kind === "DoorLeaf") {
        if (!hingedDoors) return null;
        return (
            <group>
                {poses.map((p, idx) => (
                    <C12HingedDoorLeaf key={pieceId(idx) ?? idx} broken={damage?.has(pieceId(idx)??"")} onCollider={onImpact?bindPieceHit(pieceId(idx),onImpact):colliderRef(idx)} pos={p.pos} rotY={p.rotY} geometry={geometry} material={material} />
                ))}
            </group>
        );
    }

    return (
        <group>
            <instancedMesh
                ref={meshRef} name={"C12 "+batch.kind}
                args={[geometry, material, Math.max(1, batch.count)]}
                dispose={null}
                castShadow
                receiveShadow
                raycast={NOOP_RAYCAST}
            />
            {glassGeometry ? (
                <instancedMesh
                    ref={glassMeshRef} name="C12 pane"
                    args={[glassGeometry, undefined, Math.max(1, batch.count)]}
                    dispose={null}
                    raycast={NOOP_RAYCAST}
                >
                    <meshStandardMaterial
                        color="#79c4da"
                        transparent
                        opacity={0.37}
                        roughness={0.08}
                        metalness={0.18}
                        depthWrite={false}
                    />
                </instancedMesh>
            ) : null}
            {poses.length > 0 ? (
                <RigidBody type="fixed" colliders={false} friction={0.85}>
                    {glassGeometry && poses.map((p,i)=>!damage?.has(pieceId(i)??"") &&
                        <CuboidCollider key={"glass"+i} ref={onImpact ? bindPieceHit(pieceId(i), onImpact) : undefined}
                            args={[C12_WINDOW_WIDTH/2,C12_WINDOW_HEIGHT/2,0.012]}
                            position={[p.pos[0],p.pos[1]+C12_WINDOW_SILL_Y+C12_WINDOW_HEIGHT/2,p.pos[2]]} rotation={[0,p.rotY,0]}/>)}
                    {poses.map((c, idx) => renderC12PieceCollider(batch.kind, c.pos, c.rotY, pieceId(idx) ?? idx, colliderRef(idx)))}
                </RigidBody>
            ) : null}
        </group>
    );
}

function InstancedInteriorModuleBatch({
    kind,
    cells,
    skinTheme,
    material,
}: {
    readonly kind: InteriorModuleKind;
    readonly cells: readonly PlannedInteriorCell[];
    readonly skinTheme: C12SkinThemeId;
    readonly material: THREE.Material;
}): React.JSX.Element | null {
    const meshRef = useRef<THREE.InstancedMesh | null>(null);
    const geometry = useMemo(() => buildInteriorModuleStaticGeo(kind, skinTheme), [kind, skinTheme]);
    useStrictModeDispose(geometry, (g) => g.dispose());

    useLayoutEffect(() => {
        const im = meshRef.current;
        if (!im || cells.length === 0) return;
        for (let i = 0; i < cells.length; i++) {
            const cell = cells[i]!;
            _furnDummy.position.set(cell.position[0], cell.position[1], cell.position[2]);
            _furnDummy.rotation.set(0, cell.yaw, 0);
            _furnDummy.scale.set(1, 1, 1);
            _furnDummy.updateMatrix();
            im.setMatrixAt(i, _furnDummy.matrix);
        }
        im.count = cells.length;
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
    }, [cells]);

    if (cells.length === 0) return null;

    return (
        <group>
            <instancedMesh
                ref={meshRef}
                args={[geometry, material, Math.max(1, cells.length)]}
                castShadow
                receiveShadow
                raycast={NOOP_RAYCAST}
            />
            <RigidBody type="fixed" colliders={false} friction={0.75}>
                {cells.flatMap((cell, cIdx) => {
                    const c = Math.cos(cell.yaw);
                    const s = Math.sin(cell.yaw);
                    return cell.staticColliders.map((sc, sIdx) => {
                        const [lx, ly, lz] = sc.localPos;
                        const wx = cell.position[0] + lx * c + lz * s;
                        const wy = cell.position[1] + ly;
                        const wz = cell.position[2] - lx * s + lz * c;
                        return (
                            <CuboidCollider
                                key={`${cIdx}:${sIdx}`}
                                args={[sc.size[0] * 0.5, sc.size[1] * 0.5, sc.size[2] * 0.5]}
                                position={[wx, wy, wz]}
                                rotation={[0, cell.yaw, 0]}
                            />
                        );
                    });
                })}
            </RigidBody>
        </group>
    );
}

function SettlementInteriorsLayer({
    buildings,
    skinTheme,
    interiorStyle,
}: {
    readonly buildings: readonly Building[];
    readonly skinTheme: C12SkinThemeId;
    readonly interiorStyle: InteriorStyleId;
}): React.JSX.Element | null {
    const interiorMat = useMemo(
        () => createRgb555CadMaterial({ roughness: 0.68, metalness: 0.1, inkStrength: 0.28 }),
        [],
    );
    useStrictModeDispose(interiorMat, (m) => m.dispose());

    const byModule = useMemo(() => {
        const grouped = new Map<InteriorModuleKind, PlannedInteriorCell[]>();
        if (interiorStyle === "none") return grouped;
        const styles: Exclude<InteriorStyleId, "auto" | "none">[] = ["living", "diner", "workshop"];
        for (let bIdx = 0; bIdx < buildings.length; bIdx++) {
            const building = buildings[bIdx]!;
            const housePieces: HousePiece[] = building.pieces.map((p) =>
                p.kind === "Wall"
                    ? { ...p, kind: "Doorway", opening: WINDOW_WALL_OPENING }
                    : p.kind === "Doorway"
                      ? { ...p, opening: DOOR_OPENING }
                      : p,
            );
            const effStyle = interiorStyle === "auto" ? styles[bIdx % styles.length]! : interiorStyle;
            const cells = planC12Interiors(housePieces, effStyle, skinTheme);
            for (let i = 0; i < cells.length; i++) {
                const cell = cells[i]!;
                let list = grouped.get(cell.moduleKind);
                if (!list) {
                    list = [];
                    grouped.set(cell.moduleKind, list);
                }
                list.push(cell);
            }
        }
        return grouped;
    }, [buildings, skinTheme, interiorStyle]);

    if (byModule.size === 0) return null;

    return (
        <group name="KolmoC12SettlementInteriors">
            {Array.from(byModule.entries()).map(([kind, cells]) => (
                <InstancedInteriorModuleBatch
                    key={kind}
                    kind={kind}
                    cells={cells}
                    skinTheme={skinTheme}
                    material={interiorMat}
                />
            ))}
        </group>
    );
}

export interface SettlementProps {
    readonly batches: readonly KolmoC12Batch[];
    /** Optional `@khr3/c12` `settlement.buildings` array to automatically furnish rooms with 3D CAD interiors (`berth`, `dinette`, `galley`, `workbench`). */
    readonly buildings?: readonly Building[];
    /** C12 architectural palette (`"rambler" | "marine" | "shoji" | "diner" | "industrial"`, `default: "rambler"`). */
    readonly skinTheme?: C12SkinThemeId;
    /** Interior room furnishing program (`default: "auto"`). */
    readonly interiorStyle?: InteriorStyleId;
    /** Mount all `DoorLeaf` pieces as physical Rapier revolute-hinged doors (`default: true`). */
    readonly hingedDoors?: boolean;
    /** Draw distant shells without mounting interiors, rigid bodies or joints. */
    readonly visualOnly?: boolean;
    readonly onPieceHit?:(id:string)=>void;
    readonly damage?:ReadonlySet<string>;
    readonly onImpact?:(id:string,impulse:number)=>void;
}

export function Settlement({
    batches,
    buildings,
    skinTheme = "rambler",
    interiorStyle = "auto",
    hingedDoors = true,
    visualOnly = false,
    onPieceHit,damage,onImpact,
}: SettlementProps): React.JSX.Element | null {
    usePlay();
    const { geos, mats, glassGeo } = useSharedSettlementThemeAssets(skinTheme);

    if (batches.length === 0) return null;

    return (
        <group name="KolmoC12Settlement">
            {batches.map((b) => (
                <C12BatchMesh
                    key={b.kind}
                    batch={b}
                    geometry={geos[b.kind]}
                    material={mats[b.kind]}
                    glassGeometry={b.kind === "Wall" ? glassGeo : null}
                    hingedDoors={hingedDoors}
                    visualOnly={visualOnly}
                    onPieceHit={onPieceHit} damage={damage} onImpact={onImpact}
                />
            ))}
            {!visualOnly && buildings && buildings.length > 0 ? (
                <SettlementInteriorsLayer
                    buildings={buildings}
                    skinTheme={skinTheme}
                    interiorStyle={interiorStyle}
                />
            ) : null}
        </group>
    );
}
