import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useWorld } from "koota/react";
import { createC12PieceGeometry } from "../../src/buildings/placement.ts";
import { readPilotTelemetry } from "../../src/ecs/actions.ts";
import { HandheldSlotTrait, typingTarget, usePlay, useStrictModeDispose } from "../../src/playContext.ts";
import { checkBuild, snapPiece } from "../../src/net/workshop.ts";
import type { Shop } from "./WorkshopWorld.tsx";
import {
    AdmittedAsset,
    HotbarState,
    PlacedProp,
    libraryActions,
    type HotbarEntry,
} from "./libraryState.ts";
import { surfaceAt } from "./island.ts";

function buildRoundedRingGeometry(widthM: number, depthM: number): THREE.BufferGeometry {
    const hw = Math.max(0.28, widthM * 0.56);
    const hd = Math.max(0.28, depthM * 0.56);
    const r = Math.min(0.22, Math.min(hw, hd) * 0.42);
    const outer = new THREE.Shape();
    outer.moveTo(-hw + r, -hd);
    outer.lineTo(hw - r, -hd);
    outer.quadraticCurveTo(hw, -hd, hw, -hd + r);
    outer.lineTo(hw, hd - r);
    outer.quadraticCurveTo(hw, hd, hw - r, hd);
    outer.lineTo(-hw + r, hd);
    outer.quadraticCurveTo(-hw, hd, -hw, hd - r);
    outer.lineTo(-hw, -hd + r);
    outer.quadraticCurveTo(-hw, -hd, -hw + r, -hd);

    const t = 0.055;
    const iHw = Math.max(0.12, hw - t);
    const iHd = Math.max(0.12, hd - t);
    const ir = Math.max(0.04, r - t * 0.6);
    const hole = new THREE.Path();
    hole.moveTo(-iHw + ir, -iHd);
    hole.lineTo(iHw - ir, -iHd);
    hole.quadraticCurveTo(iHw, -iHd, iHw, -iHd + ir);
    hole.lineTo(iHw, iHd - ir);
    hole.quadraticCurveTo(iHw, iHd, iHw - ir, iHd);
    hole.lineTo(-iHw + ir, iHd);
    hole.quadraticCurveTo(-iHw, iHd, -iHw, iHd - ir);
    hole.lineTo(-iHw, -iHd + ir);
    hole.quadraticCurveTo(-iHw, -iHd, -iHw + ir, -iHd);
    outer.holes.push(hole);

    const geo = new THREE.ShapeGeometry(outer, 6);
    geo.rotateX(-Math.PI / 2);
    return geo;
}

export function WorldPlacementRig({ shop }: { shop: Shop }): React.JSX.Element {
    const world = useWorld();
    const play = usePlay();
    const scene = useThree((s) => s.scene);
    const camera = useThree((s) => s.camera);
    const gl = useThree((s) => s.gl);

    const ghostRoot = useRef<THREE.Group>(null);
    const hoverRing = useRef<THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>>(null);
    const baseRingGeo = useMemo(() => buildRoundedRingGeometry(1, 1), []);
    useStrictModeDispose(baseRingGeo, (g) => g.dispose());

    const scratch = useMemo(
        () => ({
            cast: new THREE.Raycaster(),
            dir: new THREE.Vector3(),
            point: new THREE.Vector3(),
            hits: [] as THREE.Intersection[],
            telemetry: readPilotTelemetry(world),
            targetPos: [0, 0, 0] as [number, number, number],
            targetValid: false,
            previewPiece: null as ReturnType<typeof snapPiece> | null,
            hoveredPropId: "",
            hoveredPropLabel: "",
            hoveredPos: [0, 0, 0] as [number, number, number],
            hoveredSize: [1, 1] as [number, number],
            ghostKey: "",
            ghostDisposer: null as (() => void) | null,
            nextRaycastMs: 0,
        }),
        [world],
    );

    const currentShop = useEffectEvent(() => shop);
    useEffect(() => () => {
        scratch.ghostDisposer?.();
        scratch.ghostDisposer = null;
        scratch.ghostKey = "";
    }, [scratch]);

    useEffect(() => {
        scratch.cast.far = 9.5;
        const actions = libraryActions(world);
        if (!world.has(HotbarState)) world.add(HotbarState());
        if (!world.has(HandheldSlotTrait)) world.add(HandheldSlotTrait());

        function syncHandheldFromHotbar(): void {
            const state = world.get(HotbarState);
            if (!state) return;
            const entry: HotbarEntry | null = state.activeSlot > 0 ? state.slots[state.activeSlot - 1] ?? null : null;
            if (entry?.kind === "armory") {
                world.set(HandheldSlotTrait, { active: "firearm", armory: entry.armory });
            } else if (world.get(HandheldSlotTrait)?.active === "firearm") {
                world.set(HandheldSlotTrait, { active: "none", armory: null });
            }
        }

        function onKeyDown(e: KeyboardEvent): void {
            if (
                e.repeat ||
                typingTarget() ||
                document.documentElement.dataset.kolmoMenuOpen === "true" ||
                e.ctrlKey ||
                e.metaKey ||
                e.altKey
            )
                return;
            if (readPilotTelemetry(world, scratch.telemetry).mode !== "foot") return;

            if (e.code === "Backquote" || e.code === "Digit0") {
                actions.selectHotbarSlot(0);
                syncHandheldFromHotbar();
                return;
            }
            if (/^Digit[1-9]$/.test(e.code)) {
                const slot = Number(e.code.slice(5));
                actions.selectHotbarSlot(slot);
                syncHandheldFromHotbar();
                return;
            }
            if (e.code === "KeyR") {
                actions.rotateHotbar(e.shiftKey);
            }
        }

        let downX = 0;
        let downY = 0;
        function onPointerDown(e: PointerEvent): void {
            downX = e.clientX;
            downY = e.clientY;
        }

        function onPointerUp(e: PointerEvent): void {
            const shop = currentShop();
            if (
                play.paused ||
                document.documentElement.dataset.kolmoMenuOpen === "true" ||
                e.target !== gl.domElement
            )
                return;
            if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
            if (readPilotTelemetry(world, scratch.telemetry).mode !== "foot") return;
            if (shop.hand) return;

            const state = world.get(HotbarState);
            if (!state) return;

            // RMB quick-picks hovered PlacedProp regardless of slot, or LMB when Hand (slot 0) is active
            if ((e.button === 2 || (e.button === 0 && state.activeSlot === 0)) && scratch.hoveredPropId) {
                const picked = actions.pickupPlacement(scratch.hoveredPropId);
                if (picked) {
                    scratch.hoveredPropId = "";
                    world.set(HotbarState, { ...world.get(HotbarState)!, hoverLabel: "" });
                }
                return;
            }

            if (e.button !== 0 || state.activeSlot === 0) return;
            const entry = state.slots[state.activeSlot - 1];
            if (!entry || entry.kind === "armory") return;
            if (!scratch.targetValid && entry.kind !== "c12") return;

            const yawRad = (state.yawHalfSteps * Math.PI) / 12;
            if (entry.kind === "prop") {
                actions.placeProceduralProp(entry.propId, scratch.targetPos, yawRad);
            } else if (entry.kind === "library") {
                const found = world
                    .query(AdmittedAsset)
                    .find((ent) => ent.get(AdmittedAsset)!.item.id === entry.assetId)
                    ?.get(AdmittedAsset)?.item;
                if (found) actions.place(found, () => scratch.targetPos, yawRad, true);
            } else if (entry.kind === "c12") {
                // Edge pieces sit half a bay from their origin. Re-snapping that
                // offset would move a wall to the next plot on two of the sides.
                const preview = scratch.previewPiece;
                if (!ghostRoot.current?.visible || !preview || preview.kind !== entry.plan) return;
                try {
                    const piece = { ...preview, updatedAtMs: Date.now() };
                    checkBuild(shop.snapshot, piece);
                    shop.run.place(shop.client, piece);
                } catch {
                    shop.run.tell("Invalid building site");
                }
            }
        }

        syncHandheldFromHotbar();
        window.addEventListener("keydown", onKeyDown);
        gl.domElement.addEventListener("pointerdown", onPointerDown);
        gl.domElement.addEventListener("pointerup", onPointerUp);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            gl.domElement.removeEventListener("pointerdown", onPointerDown);
            gl.domElement.removeEventListener("pointerup", onPointerUp);
        };
    }, [world, play, gl, scratch]);

    useFrame(() => {
        const ghost = ghostRoot.current;
        const ring = hoverRing.current;
        if (!ghost || !ring) return;

        if (
            play.paused ||
            document.documentElement.dataset.kolmoMenuOpen === "true" ||
            readPilotTelemetry(world, scratch.telemetry).mode !== "foot" ||
            !!shop.hand
        ) {
            ghost.visible = false;
            ring.visible = false;
            return;
        }

        const state = world.get(HotbarState);
        if (!state) return;
        const entry = state.activeSlot > 0 ? state.slots[state.activeSlot - 1] ?? null : null;

        // Rebuild preview ghost mesh only when active hotbar item identity changes
        const wantKey = !entry || entry.kind === "armory"
            ? ""
            : entry.kind === "prop"
              ? `prop:${entry.propId}`
              : entry.kind === "c12"
                ? `c12:${entry.plan}`
                : `lib:${entry.assetId}`;

        if (wantKey !== scratch.ghostKey) {
            scratch.ghostDisposer?.();
            scratch.ghostDisposer = null;
            ghost.clear();
            scratch.ghostKey = wantKey;

            if (entry?.kind === "prop") {
                const src = libraryActions(world).proceduralBundle(entry.propId).scene.clone(true);
                const ghostMat = new THREE.MeshBasicMaterial({
                    color: 0x62efbc,
                    transparent: true,
                    opacity: 0.44,
                    depthWrite: false,
                });
                src.traverse((o) => {
                    if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = ghostMat;
                });
                ghost.add(src);
                scratch.ghostDisposer = () => ghostMat.dispose();
            } else if (entry?.kind === "c12") {
                const geo =
                    entry.plan === "Crate"
                        ? new THREE.BoxGeometry(1.1, 0.72, 0.74).translate(0, 0.36, 0)
                        : createC12PieceGeometry(entry.plan);
                const mat = new THREE.MeshBasicMaterial({
                    color: 0x62efbc,
                    transparent: true,
                    opacity: 0.44,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                });
                ghost.add(new THREE.Mesh(geo, mat));
                scratch.ghostDisposer = () => {
                    geo.dispose();
                    mat.dispose();
                };
            } else if (entry?.kind === "library") {
                const found = world
                    .query(AdmittedAsset)
                    .find((ent) => ent.get(AdmittedAsset)!.item.id === entry.assetId)
                    ?.get(AdmittedAsset)?.item;
                if (found) {
                    const src = found.bundle.scene.clone(true);
                    const ghostMat = new THREE.MeshBasicMaterial({
                        color: 0x62efbc,
                        transparent: true,
                        opacity: 0.44,
                        depthWrite: false,
                    });
                    src.traverse((o) => {
                        if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = ghostMat;
                    });
                    ghost.add(src);
                    scratch.ghostDisposer = () => ghostMat.dispose();
                }
            }
        }

        const now = performance.now();
        if (now >= scratch.nextRaycastMs) {
            scratch.nextRaycastMs = now + 75;
            camera.getWorldDirection(scratch.dir);
            scratch.cast.set(camera.position, scratch.dir);
            scratch.hits.length = 0;
            scratch.cast.intersectObjects(scene.children, true, scratch.hits);

            let hitPropId = "";
            for (const h of scratch.hits) {
                if (h.distance < 0.25) continue;
                let cur: THREE.Object3D | null = h.object;
                let isGhost = false;
                while (cur) {
                    if (cur === ghost || cur === ring) {
                        isGhost = true;
                        break;
                    }
                    if (cur.userData?.kolmoEntityKind === "prop" && typeof cur.userData.kolmoEntityId === "string") {
                        hitPropId = cur.userData.kolmoEntityId;
                        break;
                    }
                    cur = cur.parent;
                }
                if (isGhost) continue;
                if (hitPropId) break;
            }

            let nextLabel = "";
            if (hitPropId) {
                const placed = world
                    .query(PlacedProp)
                    .find((ent) => ent.get(PlacedProp)!.placement.instanceId === hitPropId)
                    ?.get(PlacedProp)?.placement;
                if (placed) {
                    scratch.hoveredPropId = hitPropId;
                    nextLabel = `Pick up ${placed.label}`;
                    const box = new THREE.Box3();
                    placed.bundle.scene.traverse((m) => {
                        if (!(m as THREE.Mesh).isMesh) return;
                        const mesh = m as THREE.Mesh;
                        mesh.geometry.computeBoundingBox();
                        if (mesh.geometry.boundingBox) {
                            const lb = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrix);
                            box.union(lb);
                        }
                    });
                    const sz = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
                    scratch.hoveredPos = [placed.position[0], placed.position[1] + 0.03, placed.position[2]];
                    scratch.hoveredSize = [Math.max(0.7, sz.x), Math.max(0.7, sz.z)];
                } else {
                    scratch.hoveredPropId = "";
                }
            } else {
                scratch.hoveredPropId = "";
            }

            if (state.hoverLabel !== nextLabel) {
                world.set(HotbarState, { ...state, hoverLabel: nextLabel });
            }
        }

        if (scratch.hoveredPropId) {
            ring.visible = true;
            ring.position.set(scratch.hoveredPos[0], scratch.hoveredPos[1], scratch.hoveredPos[2]);
            ring.scale.set(scratch.hoveredSize[0], 1, scratch.hoveredSize[1]);
        } else {
            ring.visible = false;
        }

        if (!wantKey) {
            ghost.visible = false;
            scratch.targetValid = false;
            return;
        }

        camera.getWorldDirection(scratch.dir);
        const reach = Math.min(5.5, 1.85 / Math.max(0.08, -scratch.dir.y));
        scratch.point.copy(camera.position).addScaledVector(scratch.dir, Math.max(2.1, reach));

        scratch.previewPiece = null;
        if (entry?.kind === "c12") {
            const sx = Math.round(scratch.point.x / 3) * 3;
            const sz = Math.round(scratch.point.z / 3) * 3;
            const floor = shop.pieces.find(
                (p) => p.kind === "FoundationSquare" && p.position[0] === sx && p.position[2] === sz,
            );
            const adjacent = shop.pieces.find(
                (p) => p.kind === "FoundationSquare" && Math.hypot(p.position[0] - sx, p.position[2] - sz) === 3,
            );
            const h = floor?.position[1] ?? adjacent?.position[1] ?? surfaceAt(sx, sz, 0.18)[1];
            const c12Turn = Math.round(state.yawHalfSteps / 2) % 4;
            const piece = snapPiece(entry.plan, sx, sz, c12Turn, h, 0);
            scratch.previewPiece = piece;
            ghost.position.set(...piece.position);
            ghost.rotation.y = (piece.yawStep * Math.PI) / 6;
            let ok = shop.run.canBuild(entry.plan) && !shop.run.siteIssue(piece);
            try {
                checkBuild(shop.snapshot, piece);
            } catch {
                ok = false;
            }
            ghost.traverse((o) => {
                if ((o as THREE.Mesh).isMesh) {
                    ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).color.setHex(ok ? 0x62efbc : 0xff7754);
                }
            });
            scratch.targetValid = ok;
            ghost.visible = true;
        } else {
            const pos = surfaceAt(scratch.point.x, scratch.point.z, 0);
            scratch.targetPos = pos;
            scratch.targetValid = true;
            ghost.position.set(pos[0], pos[1], pos[2]);
            ghost.rotation.y = (state.yawHalfSteps * Math.PI) / 12;
            ghost.visible = true;
        }
    });

    return (
        <>
            <group ref={ghostRoot} name="Hotbar placement ghost" visible={false} />
            <mesh ref={hoverRing} geometry={baseRingGeo} name="Prop hover ring" visible={false} renderOrder={8}>
                <meshBasicMaterial color="#e09a2b" transparent opacity={0.9} depthWrite={false} side={THREE.DoubleSide} />
            </mesh>
        </>
    );
}
