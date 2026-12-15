import { memo, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useFrame } from "@react-three/fiber";
import { CuboidCollider, RigidBody } from "@react-three/rapier";
import { useTrait, useWorld } from "koota/react";
import { roadFromPoints } from "@khr3/roads";
import { Matrix4, type InstancedMesh } from "three";
import { terrainDisplacement } from "./worldEdits.ts";
import { bindPieceHit } from "./pieceHits.ts";
import { createKolmoRoadTexture } from "./textures.ts";
import { buildRoadRibbonGeometry } from "./world.ts";
import { makeChamferBox, makeLathe, makeTaperedStrut } from "./cad/hardware.ts";
import { readPilotTelemetry, trackWorldStream, WorldStreamTrait, type PilotLiveTelemetry } from "./ecs/headless.ts";
import { useStrictModeDispose } from "./playContext.ts";
import { Settlement } from "./Settlement.tsx";
import { RoadRibbon, Terrain } from "./Terrain.tsx";
import type { SeededWorld, WorldTile, WorldEdits, WorldDistrict } from "./world.ts";

const Crossing = memo(function Crossing({ plan, edits }: { plan: Extract<SeededWorld, { coastal: true }>; edits?: WorldEdits }) {
    const { center, length, width, depth, yaw, spans } = plan.deck;
    const span = length / spans.length;
    useSyncExternalStore(edits?.subscribe ?? noSubscription, () => edits?.revision(plan.key + ".bridge") ?? 0);
    const parts = useMemo(
        () => ({
            deck: makeChamferBox([width + 1, depth, span], 0.06),
            rail: makeChamferBox([0.32, 0.86, span], 0.06),
            pier: makeTaperedStrut([0, -22, 0], [0, -0.3, 0], 1.85, 1.3, 12),
            surface: buildRoadRibbonGeometry(
                roadFromPoints(
                    [
                        [0, 0, -span / 2],
                        [0, 0, span / 2],
                    ],
                    width / 2,
                    3,
                ),
            ),
            markings: createKolmoRoadTexture(true),
        }),
        [span, width, depth],
    );
    useStrictModeDispose(parts, (p) => Object.values(p).forEach((g) => g.dispose()));
    return (
        <RigidBody type="fixed" colliders={false} position={center} rotation={[0, yaw, 0]}>
            {spans.map((s) => {
                if (edits?.isRemoved(s.id)) return null;
                const hit = bindPieceHit(s.id, edits?.remove);
                const railLength = s.first || s.last ? span - 9 : span;
                return (
                    <group key={s.id} position-z={s.z}>
                        <CuboidCollider ref={hit} args={[(width + 1) / 2, depth / 2, span / 2]} />
                        <mesh geometry={parts.deck} receiveShadow>
                            <meshStandardMaterial color="#656b68" />
                        </mesh>
                        <mesh geometry={parts.surface} position-y={depth / 2 + 0.025} receiveShadow>
                            <meshStandardMaterial map={parts.markings} roughness={0.85} />
                        </mesh>
                        {[-1, 1].map((side) => (
                            <group key={side} position={[(side * width) / 2, 0.8, s.first ? 4.5 : s.last ? -4.5 : 0]}>
                                <CuboidCollider ref={hit} args={[0.16, 0.43, railLength / 2]} />
                                <mesh geometry={parts.rail} scale-z={railLength / span}>
                                    <meshStandardMaterial color="#da974d" />
                                </mesh>
                            </group>
                        ))}
                        <CuboidCollider ref={hit} args={[1.3, 10.8, 1.3]} position={[0, -11.2, 0]} />
                        <mesh geometry={parts.pier}>
                            <meshStandardMaterial color="#585d59" />
                        </mesh>
                    </group>
                );
            })}
        </RigidBody>
    );
});

function Grove({ tile, heights, edits }: { tile: WorldTile; heights: Float32Array; edits?: WorldEdits }) {
    const trunks = useRef<InstancedMesh>(null);
    const crowns = useRef<InstancedMesh>(null);
    const shapes = useMemo(
        () => ({
            trunk: makeTaperedStrut([0, -0.35, 0], [0, 5, 0], 0.32, 0.16, 7),
            crown: makeLathe(
                [
                    [0, 1.9],
                    [2.3, 2.4],
                    [1.15, 4.2],
                    [1.8, 4.15],
                    [0.7, 6],
                    [1.2, 5.9],
                    [0, 8.5],
                ],
                8,
            ),
        }),
        [],
    );
    useStrictModeDispose(shapes, (p) => {
        p.trunk.dispose();
        p.crown.dispose();
    });
    const revision = useSyncExternalStore(
        edits?.subscribe ?? noSubscription,
        () => edits?.revision(tile.id.split(".", 2).join(".")) ?? 0,
    );
    const trees = useMemo(
        () => tile.trees.filter((t) => heights[t.sample]! > 0 && !edits?.isRemoved(t.id)),
        [tile, heights, edits, revision],
    );
    useLayoutEffect(() => {
        const m = new Matrix4();
        for (const mesh of [trunks.current!, crowns.current!]) {
            mesh.count = trees.length;
            trees.forEach((t, i) => {
                m.makeScale(t.scale, t.scale, t.scale).setPosition(t.x, heights[t.sample]!, t.z);
                mesh.setMatrixAt(i, m);
            });
            mesh.instanceMatrix.needsUpdate = true;
            mesh.computeBoundingSphere();
        }
    }, [trees, heights]);
    return (
        <>
            <instancedMesh ref={trunks} args={[shapes.trunk, undefined, tile.trees.length]}>
                <meshStandardMaterial color="#614739" flatShading />
            </instancedMesh>
            <instancedMesh ref={crowns} args={[shapes.crown, undefined, tile.trees.length]}>
                <meshStandardMaterial color="#285c42" flatShading />
            </instancedMesh>
            <RigidBody type="fixed" colliders={false}>
                {trees.map((t) => (
                    <CuboidCollider
                        key={t.id}
                        ref={bindPieceHit(t.id, edits?.remove)}
                        position={[t.x, heights[t.sample]! + 2.5 * t.scale, t.z]}
                        args={[0.25 * t.scale, 2.5 * t.scale, 0.25 * t.scale]}
                    />
                ))}
            </RigidBody>
        </>
    );
}

export const TerrainTile = memo(function TerrainTile({ tile, edits }: { tile: WorldTile; edits?: WorldEdits }) {
    const revision = useSyncExternalStore(edits?.subscribe ?? noSubscription, () => edits?.terrainRevision(tile) ?? "");
    const heights = useMemo(() => edits?.heights(tile) ?? tile.heights, [edits, tile, revision]);
    const displacement = useMemo(
        () => (heights === tile.heights ? undefined : terrainDisplacement(tile, heights)),
        [tile, heights],
    );
    return (
        <>
            <Terrain
                key={revision}
                heights={heights}
                segments={tile.segments}
                size={tile.size}
                position={tile.position}
                color={tile.color}
                road={tile.road}
            />
            {tile.trees.length > 0 && <Grove tile={tile} heights={heights} edits={edits} />}
            {tile.road && <RoadRibbon road={tile.road} displacement={displacement} />}
        </>
    );
});

const District = memo(function District({
    source,
    edits,
    active,
    island,
    service,
}: {
    source: WorldDistrict;
    edits?: WorldEdits;
    active: boolean;
    island?: boolean;
    service?: boolean;
}) {
    const revision = useSyncExternalStore(edits?.subscribe ?? noSubscription, () => edits?.revision(source.id) ?? 0);
    const current = useMemo(() => edits?.project(source) ?? source, [source, edits, revision]);
    return (
        <Settlement
            batches={current.batches}
            buildings={current.buildings}
            skinTheme={island ? "marine" : service ? "diner" : "industrial"}
            visualOnly={!active}
            onPieceHit={edits?.remove}
        />
    );
});
const noSubscription = () => () => {};

/** Mount inside Game. The caller owns water, vehicles, characters and game rules. */
export function SeededLandscape({ plan, edits }: { plan: SeededWorld; edits?: WorldEdits }) {
    if (edits && edits.key !== plan.key) throw new Error("World recipe mismatch");
    const world = useWorld();
    const stream = useTrait(world, WorldStreamTrait);
    const scratch = useRef<PilotLiveTelemetry | undefined>(undefined);
    useEffect(
        () => () => {
            if (world.has(WorldStreamTrait)) world.remove(WorldStreamTrait);
        },
        [world],
    );
    useFrame(() => {
        const pilot = (scratch.current = readPilotTelemetry(world, scratch.current));
        trackWorldStream(world, plan, pilot.position[0], pilot.position[2]);
    });
    const tiles = useMemo(
        () => ((stream?.mainland || !plan.coastal) ? plan.windowAt(stream?.sector ?? 0, stream?.lane ?? 0) : []),
        [plan, stream?.mainland, stream?.sector, stream?.lane],
    );
    return (
        <>
            {plan.island && <TerrainTile edits={edits} tile={plan.island} />}
            {plan.coastal && <Crossing plan={plan} edits={edits} />}
            {plan.ports.map((p, i) => (
                <District key={p.id} source={p} island edits={edits} active={stream?.port === i} />
            ))}
            {tiles.map((tile) => (
                <TerrainTile edits={edits} key={tile.id} tile={tile} />
            ))}
            {tiles.map(
                ({ settlement: s }) =>
                    s && (
                        <District
                            key={s.id}
                            source={s}
                            edits={edits}
                            service={!plan.coastal}
                            active={!plan.coastal || plan.sectorAt(s.center[0], s.center[2]) === stream?.sector}
                        />
                    ),
            )}
        </>
    );
}
