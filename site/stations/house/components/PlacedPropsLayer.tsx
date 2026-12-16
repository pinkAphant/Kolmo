import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { easing } from 'maath';
import { poseToFloat } from '@khr3/c12';
import type { HousePiece, PlacedGlbProp } from '../types/houseSchema';
import { analyzeFloorplanRooms, buildPropObb2D, type AnalyzedRoomZone, type AnalyzedWallSlot } from '../engine/autoFurnishEngine';
import {
  ensureGlbCatalogLoaded,
  getGlbCatalogItem,
  type GlbCatalogItem,
} from '../engine/glbCatalog';
import { clonePropVisualInstance, loadPropVisualTemplate } from '../engine/glbPropLoader';
import { useHouseStore, useShallow } from '../engine/houseStore';
import { IS_SOFTWARE_GL } from '../engine/softwareGl';

// Pre-allocated scratch math objects (zero GC in useFrame / pointermove)
const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _plane = new THREE.Plane();
const _hitVec = new THREE.Vector3();
const _planeNormal = new THREE.Vector3(0, 1, 0);
const _wallNormal = new THREE.Vector3();
const _wallPoint = new THREE.Vector3();
const _ghostEuler = new THREE.Euler(0, 0, 0, 'YXZ');

interface ResolvedPlacementPose {
  readonly position: [number, number, number];
  readonly yawRad: number;
  readonly hostId?: string;
  readonly snappedToWall?: boolean;
}

function snapScalar(val: number, step: number): number {
  if (step <= 0) return val;
  return Math.round(val / step) * step;
}

function pointInsidePadWithMargin(
  px: number,
  pz: number,
  edges: AnalyzedRoomZone['pads'][number]['edges'],
  eps = -0.18,
): boolean {
  for (const edge of edges) {
    const d = (px - edge.mid[0]) * edge.inwardNormal[0] + (pz - edge.mid[1]) * edge.inwardNormal[1];
    if (d < eps) return false;
  }
  return true;
}

function createSelectionWireGeo(meta: GlbCatalogItem | undefined): THREE.EdgesGeometry {
  const w = Math.max(0.16, (meta?.widthM ?? 0.6) + 0.04);
  const h = Math.max(0.12, (meta?.heightM ?? 0.6) + 0.03);
  const d = Math.max(0.16, (meta?.depthM ?? 0.6) + 0.04);
  const cx = meta?.centerXM ?? 0;
  const cz = meta?.centerZM ?? 0;
  const box = new THREE.BoxGeometry(w, h, d);
  box.translate(cx, h * 0.5, cz);
  const edges = new THREE.EdgesGeometry(box);
  box.dispose();
  return edges;
}

function PlacedPropInstance({
  prop,
  isSelected,
  visible,
  interactive,
  registerGroup,
  onPointerDownProp,
  onRightClickProp,
}: {
  prop: PlacedGlbProp;
  isSelected: boolean;
  visible: boolean;
  interactive: boolean;
  registerGroup: (id: string, group: THREE.Group | null) => void;
  onPointerDownProp: (e: ThreeEvent<PointerEvent>, prop: PlacedGlbProp) => void;
  onRightClickProp: (id: string) => void;
}) {
  const groupRef = useRef<THREE.Group | null>(null);
  const [visualGroup, setVisualGroup] = useState<THREE.Group | null>(null);
  const meta = getGlbCatalogItem(prop.file);
  const scale = prop.scale ?? 1;

  useEffect(() => {
    let cancelled = false;
    setVisualGroup(null);
    void loadPropVisualTemplate(prop.file)
      .then((tmpl) => {
        if (cancelled) return;
        setVisualGroup(clonePropVisualInstance(tmpl));
      })
      .catch(() => {
        // Fallback dimension proxy stays visible if an asset fails to stream
      });
    return () => {
      cancelled = true;
    };
  }, [prop.file]);

  const setRef = useCallback(
    (node: THREE.Group | null) => {
      groupRef.current = node;
      registerGroup(prop.id, node);
    },
    [prop.id, registerGroup],
  );

  const wireGeo = useMemo(
    () => (isSelected || prop.pinned ? createSelectionWireGeo(meta) : null),
    [isSelected, prop.pinned, meta],
  );

  useEffect(() => {
    return () => {
      wireGeo?.dispose();
    };
  }, [wireGeo]);

  const w = meta?.widthM ?? 0.6;
  const h = meta?.heightM ?? 0.6;
  const d = meta?.depthM ?? 0.6;
  const cx = meta?.centerXM ?? 0;
  const cz = meta?.centerZM ?? 0;
  const frontArrowZ = cz + d * 0.5 + 0.12;

  return (
    <group
      ref={setRef}
      visible={visible}
      position={[prop.position[0], prop.position[1], prop.position[2]]}
      rotation={[0, prop.yawRad, 0]}
      scale={[scale, scale, scale]}
      onPointerDown={
        interactive
          ? (e) => {
              onPointerDownProp(e, prop);
            }
          : undefined
      }
      onContextMenu={
        interactive
          ? (e) => {
              e.stopPropagation();
              e.nativeEvent.preventDefault();
              if (e.delta <= 5) onRightClickProp(prop.id);
            }
          : undefined
      }
    >
      {visualGroup ? (
        <primitive object={visualGroup} />
      ) : (
        <mesh position={[cx, h * 0.5, cz]} castShadow receiveShadow>
          <boxGeometry args={[Math.max(0.14, w), Math.max(0.1, h), Math.max(0.14, d)]} />
          <meshStandardMaterial color="#334155" roughness={0.75} transparent opacity={0.65} />
        </mesh>
      )}

      {wireGeo && (isSelected || prop.pinned) && (
        <lineSegments geometry={wireGeo} renderOrder={14} raycast={() => null}>
          <lineBasicMaterial
            color={isSelected ? '#38bdf8' : '#f59e0b'}
            transparent
            opacity={isSelected ? 0.92 : 0.58}
            depthWrite={false}
          />
        </lineSegments>
      )}

      {/* Forward (+Z) orientation chevron on selected item */}
      {isSelected && (
        <mesh
          position={[cx, 0.025, frontArrowZ]}
          rotation={[Math.PI * 0.5, 0, 0]}
          renderOrder={15}
          raycast={() => null}
        >
          <coneGeometry args={[0.075, 0.16, 4]} />
          <meshBasicMaterial color="#38bdf8" depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

export function PlacedPropsLayer({ pieces }: { pieces: readonly HousePiece[] }) {
  const { camera, gl, controls, invalidate } = useThree();
  const [catalogReadyTick, setCatalogReadyTick] = useState(0);

  const {
    buildMode,
    activeStorey,
    skinTheme,
    props,
    deleteMode,
    selectedCatalogFile,
    selectedPropId,
    propDraftYawRad,
    selectProp,
    placeCatalogProp,
    movePlacedProp,
    removePropById,
  } = useHouseStore(
    useShallow((s) => ({
      buildMode: s.buildMode,
      activeStorey: s.activeStorey,
      skinTheme: s.skinTheme,
      props: s.props,
      deleteMode: s.deleteMode,
      selectedCatalogFile: s.selectedCatalogFile,
      selectedPropId: s.selectedPropId,
      propDraftYawRad: s.propDraftYawRad,
      selectProp: s.selectProp,
      placeCatalogProp: s.placeCatalogProp,
      movePlacedProp: s.movePlacedProp,
      removePropById: s.removePropById,
    })),
  );

  useEffect(() => {
    void ensureGlbCatalogLoaded()
      .then(() => setCatalogReadyTick((t) => t + 1))
      .catch(() => {});
  }, []);

  const analyzed = useMemo(
    () => analyzeFloorplanRooms(pieces, skinTheme),
    [pieces, skinTheme],
  );

  const propGroupsRef = useRef(new Map<string, THREE.Group>());
  const registerGroup = useCallback((id: string, group: THREE.Group | null) => {
    if (group) propGroupsRef.current.set(id, group);
    else propGroupsRef.current.delete(id);
  }, []);

  // Live 3D placement ghost state (pure ref-driven in useFrame, zero React re-renders)
  const ghostWrapRef = useRef<THREE.Group | null>(null);
  const ghostTargetPosRef = useRef(new THREE.Vector3());
  const ghostTargetQuatRef = useRef(new THREE.Quaternion());
  const ghostVisibleRef = useRef(false);
  const activeGhostPoseRef = useRef<ResolvedPlacementPose | null>(null);
  const lastPointerClientRef = useRef<{ x: number; y: number; shiftKey: boolean } | null>(null);
  const [ghostVisual, setGhostVisual] = useState<THREE.Group | null>(null);

  useEffect(() => {
    if (!selectedCatalogFile || buildMode !== 'furnish' || deleteMode) {
      setGhostVisual(null);
      if (ghostWrapRef.current) ghostWrapRef.current.visible = false;
      ghostVisibleRef.current = false;
      activeGhostPoseRef.current = null;
      return;
    }
    let cancelled = false;
    void loadPropVisualTemplate(selectedCatalogFile)
      .then((tmpl) => {
        if (cancelled) return;
        const clone = clonePropVisualInstance(tmpl);
        clone.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.raycast = () => null;
          }
        });
        setGhostVisual(clone);
      })
      .catch(() => {
        if (!cancelled) setGhostVisual(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCatalogFile, buildMode, deleteMode]);

  const ghostMeta = useMemo(
    () => (selectedCatalogFile ? getGlbCatalogItem(selectedCatalogFile) : undefined),
    [selectedCatalogFile, catalogReadyTick],
  );

  const ghostWireGeo = useMemo(
    () => (selectedCatalogFile ? createSelectionWireGeo(ghostMeta) : null),
    [selectedCatalogFile, ghostMeta],
  );

  useEffect(() => {
    return () => {
      ghostWireGeo?.dispose();
    };
  }, [ghostWireGeo]);

  const isPropVisibleOnStorey = useCallback(
    (prop: PlacedGlbProp): boolean => {
      if (activeStorey === 'all') return true;
      const propStorey = Math.round(prop.position[1] / 3);
      return propStorey <= activeStorey;
    },
    [activeStorey],
  );

  /**
   * Projects a screen pointer coordinate onto:
   * 1) Visible `isSurfaceHost` tabletops (for tabletop props),
   * 2) Visible C12 wall planes (for wall mounts & magnetic wall-back alignment),
   * 3) Visible C12 floor pads (with 12.5 cm CAD snap or Shift free millimeter placement).
   */
  const projectScreenToPose = useCallback(
    (
      clientX: number,
      clientY: number,
      itemMeta: GlbCatalogItem | undefined,
      yawOffsetRad: number,
      freeSnap: boolean,
      excludePropIds?: ReadonlySet<string>,
    ): ResolvedPlacementPose | null => {
      const rect = gl.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_ndc, camera);
      const ray = _raycaster.ray;

      const wM = itemMeta?.widthM ?? 0.6;
      const hM = itemMeta?.heightM ?? 0.6;
      const dM = itemMeta?.depthM ?? 0.6;
      const cxM = itemMeta?.centerXM ?? 0;
      const czM = itemMeta?.centerZM ?? 0;
      const slot = itemMeta?.slot ?? 'floor';
      const gridStep = freeSnap ? 0 : 0.125;
      const topStep = freeSnap ? 0 : 0.05;

      const currentProps = useHouseStore.getState().props;

      // 1. Tabletop Surface-Host Ray Projection (for tabletop props & small items)
      const canStackOnTable = slot === 'top' || (slot !== 'wall' && slot !== 'mount' && hM <= 0.68 && wM <= 0.95 && dM <= 0.95);
      if (canStackOnTable) {
        let bestHostDist = Infinity;
        let bestHostPose: ResolvedPlacementPose | null = null;

        for (const host of currentProps) {
          if (excludePropIds?.has(host.id)) continue;
          if (!isPropVisibleOnStorey(host)) continue;
          const hostMeta = getGlbCatalogItem(host.file);
          if (!hostMeta || !hostMeta.isSurfaceHost) continue;

          const hostScale = host.scale ?? 1;
          const topY = host.position[1] + hostMeta.heightM * hostScale;
          _plane.setFromNormalAndCoplanarPoint(_planeNormal, _wallPoint.set(0, topY, 0));
          const hit = ray.intersectPlane(_plane, _hitVec);
          if (!hit) continue;
          const rayDist = hit.distanceTo(ray.origin);
          if (rayDist >= bestHostDist) continue;

          const hostObb = buildPropObb2D(host.position[0], host.position[2], host.yawRad, hostMeta, hostScale);
          const dx = hit.x - hostObb.cx;
          const dz = hit.z - hostObb.cz;
          const localU = dx * hostObb.ux + dz * hostObb.uz;
          const localV = dx * hostObb.vx + dz * hostObb.vz;

          if (Math.abs(localU) <= hostObb.halfW + 0.06 && Math.abs(localV) <= hostObb.halfD + 0.06) {
            const maxU = Math.max(0, hostObb.halfW - Math.min(hostObb.halfW * 0.8, wM * 0.45));
            const maxV = Math.max(0, hostObb.halfD - Math.min(hostObb.halfD * 0.8, dM * 0.45));
            const clampedU = snapScalar(Math.max(-maxU, Math.min(maxU, localU)), topStep);
            const clampedV = snapScalar(Math.max(-maxV, Math.min(maxV, localV)), topStep);

            const worldYaw = host.yawRad + yawOffsetRad;
            const worldCenterX = hostObb.cx + clampedU * hostObb.ux + clampedV * hostObb.vx;
            const worldCenterZ = hostObb.cz + clampedU * hostObb.uz + clampedV * hostObb.vz;
            const c = Math.cos(worldYaw);
            const s = Math.sin(worldYaw);
            bestHostDist = rayDist;
            bestHostPose = {
              position: [
                worldCenterX - (cxM * c + czM * s),
                topY,
                worldCenterZ - (-cxM * s + czM * c),
              ],
              yawRad: worldYaw,
              hostId: host.id,
            };
          }
        }
        if (bestHostPose) return bestHostPose;
      }

      // 2. Direct Wall-Plane Ray Projection for Wall Mounts (`slot === 'mount'`)
      const visibleRooms = analyzed.rooms.filter(
        (r) => activeStorey === 'all' || r.storey <= activeStorey,
      );

      if (slot === 'mount') {
        let bestMountDist = Infinity;
        let bestMountPose: ResolvedPlacementPose | null = null;

        for (const room of visibleRooms) {
          for (const ws of room.wallSlots) {
            if (ws.isWindowWall) continue;
            // Only mount onto inward wall faces facing toward the camera ray
            const dotRay = ray.direction.x * ws.inwardNormal[0] + ray.direction.z * ws.inwardNormal[1];
            if (dotRay > -0.04) continue;

            _wallNormal.set(ws.inwardNormal[0], 0, ws.inwardNormal[1]);
            _wallPoint.set(
              ws.mid[0] + ws.inwardNormal[0] * 0.115,
              ws.storeyY + 1.5,
              ws.mid[1] + ws.inwardNormal[1] * 0.115,
            );
            _plane.setFromNormalAndCoplanarPoint(_wallNormal, _wallPoint);
            const hit = ray.intersectPlane(_plane, _hitVec);
            if (!hit) continue;
            if (hit.y < ws.storeyY + 0.15 || hit.y > ws.storeyY + 2.9) continue;

            const u = (hit.x - ws.mid[0]) * ws.tangent[0] + (hit.z - ws.mid[1]) * ws.tangent[1];
            const halfSpan = ws.usableSpanM * 0.5;
            if (Math.abs(u) > halfSpan + 0.15) continue;

            const dist = hit.distanceTo(ray.origin);
            if (dist >= bestMountDist) continue;

            const maxU = Math.max(0, halfSpan - wM * 0.5 - 0.05);
            const snappedU = snapScalar(Math.max(-maxU, Math.min(maxU, u)), gridStep);
            const snappedY = snapScalar(
              Math.max(ws.storeyY + 0.45, Math.min(ws.storeyY + 2.65 - hM, hit.y - hM * 0.5)),
              topStep,
            );
            const inwardDist = 0.125 + dM * 0.5 - czM;
            const lateral = snappedU - cxM;
            bestMountDist = dist;
            bestMountPose = {
              position: [
                ws.mid[0] + ws.inwardNormal[0] * inwardDist + ws.tangent[0] * lateral,
                snappedY,
                ws.mid[1] + ws.inwardNormal[1] * inwardDist + ws.tangent[1] * lateral,
              ],
              yawRad: Math.atan2(ws.inwardNormal[0], ws.inwardNormal[1]) + yawOffsetRad,
              snappedToWall: true,
            };
          }
        }
        if (bestMountPose) return bestMountPose;
      }

      // 3. Floor Slab Projection (testing highest visible storey pads first) + Magnetic Wall-Back Alignment
      const storeysDesc = Array.from(new Set(visibleRooms.map((r) => r.storey))).sort((a, b) => b - a);
      let hitFloor: { x: number; y: number; z: number; room: AnalyzedRoomZone | null } | null = null;

      for (const st of storeysDesc) {
        const storeyY = st * 3.0;
        _plane.setFromNormalAndCoplanarPoint(_planeNormal, _wallPoint.set(0, storeyY, 0));
        const hit = ray.intersectPlane(_plane, _hitVec);
        if (!hit) continue;

        for (const room of visibleRooms) {
          if (room.storey !== st) continue;
          if (room.pads.some((pad) => pointInsidePadWithMargin(hit.x, hit.z, pad.edges, -0.16))) {
            hitFloor = { x: hit.x, y: storeyY, z: hit.z, room };
            break;
          }
        }
        if (hitFloor) break;
      }

      // Fallback to ground plane y = 0 near origin so users can stage items even around open decks
      if (!hitFloor) {
        _plane.setFromNormalAndCoplanarPoint(_planeNormal, _wallPoint.set(0, 0, 0));
        const hit = ray.intersectPlane(_plane, _hitVec);
        if (!hit || Math.hypot(hit.x, hit.z) > 85) return null;
        hitFloor = { x: hit.x, y: 0, z: hit.z, room: null };
      }

      // Magnetic wall-back alignment when placing wall anchors (or floor items near walls when Shift isn't held)
      if (!freeSnap && hitFloor.room && (slot === 'wall' || slot === 'mount')) {
        let bestWall: AnalyzedWallSlot | null = null;
        let bestWallDist = 0.68 + dM * 0.5;

        for (const ws of hitFloor.room.wallSlots) {
          if (hM > ws.maxHeightM + 0.15) continue;
          const along = (hitFloor.x - ws.mid[0]) * ws.tangent[0] + (hitFloor.z - ws.mid[1]) * ws.tangent[1];
          if (Math.abs(along) > ws.usableSpanM * 0.5 + 0.2) continue;
          const inward = (hitFloor.x - ws.mid[0]) * ws.inwardNormal[0] + (hitFloor.z - ws.mid[1]) * ws.inwardNormal[1];
          if (inward >= -0.25 && inward < bestWallDist) {
            bestWallDist = inward;
            bestWall = ws;
          }
        }

        if (bestWall) {
          const rawAlong =
            (hitFloor.x - bestWall.mid[0]) * bestWall.tangent[0] +
            (hitFloor.z - bestWall.mid[1]) * bestWall.tangent[1];
          const maxU = Math.max(0, bestWall.usableSpanM * 0.5 - wM * 0.5 - 0.05);
          const snappedU = snapScalar(Math.max(-maxU, Math.min(maxU, rawAlong)), gridStep);
          const inwardDist = 0.135 + dM * 0.5 - czM;
          const lateral = snappedU - cxM;
          return {
            position: [
              bestWall.mid[0] + bestWall.inwardNormal[0] * inwardDist + bestWall.tangent[0] * lateral,
              slot === 'mount' ? hitFloor.y + 1.42 : hitFloor.y,
              bestWall.mid[1] + bestWall.inwardNormal[1] * inwardDist + bestWall.tangent[1] * lateral,
            ],
            yawRad: Math.atan2(bestWall.inwardNormal[0], bestWall.inwardNormal[1]) + yawOffsetRad,
            snappedToWall: true,
          };
        }
      }

      // Snap C12 wall/floor/roof pieces placed as props onto 3.0 m grid if slot === 'c12', else 12.5 cm CAD grid
      const effectiveGrid = freeSnap ? 0 : slot === 'c12' ? 1.5 : gridStep;
      return {
        position: [
          snapScalar(hitFloor.x, effectiveGrid),
          hitFloor.y,
          snapScalar(hitFloor.z, effectiveGrid),
        ],
        yawRad: yawOffsetRad,
      };
    },
    [activeStorey, analyzed.rooms, camera, gl, isPropVisibleOnStorey],
  );

  const updateGhostFromPointer = useCallback(
    (clientX: number, clientY: number, shiftKey: boolean) => {
      const s = useHouseStore.getState();
      if (s.workspace !== 'build' || s.buildMode !== 'furnish' || !s.selectedCatalogFile || s.deleteMode) {
        if (ghostWrapRef.current) ghostWrapRef.current.visible = false;
        ghostVisibleRef.current = false;
        activeGhostPoseRef.current = null;
        return;
      }
      const meta = getGlbCatalogItem(s.selectedCatalogFile);
      const pose = projectScreenToPose(clientX, clientY, meta, s.propDraftYawRad, shiftKey);
      const ghost = ghostWrapRef.current;
      if (!pose || !ghost) {
        if (ghost) ghost.visible = false;
        ghostVisibleRef.current = false;
        activeGhostPoseRef.current = null;
        return;
      }

      ghostTargetPosRef.current.set(pose.position[0], pose.position[1], pose.position[2]);
      _ghostEuler.set(0, pose.yawRad, 0);
      ghostTargetQuatRef.current.setFromEuler(_ghostEuler);
      if (!ghostVisibleRef.current || !ghost.visible || IS_SOFTWARE_GL) {
        ghost.position.copy(ghostTargetPosRef.current);
        ghost.quaternion.copy(ghostTargetQuatRef.current);
        ghost.visible = true;
        ghostVisibleRef.current = true;
      }
      activeGhostPoseRef.current = pose;
      invalidate();
    },
    [projectScreenToPose, invalidate],
  );

  // Refresh ghost immediately when user rotates with Q/E keys without moving the mouse
  useEffect(() => {
    const last = lastPointerClientRef.current;
    if (last && selectedCatalogFile && buildMode === 'furnish' && !deleteMode) {
      updateGhostFromPointer(last.x, last.y, last.shiftKey);
    }
  }, [propDraftYawRad, selectedCatalogFile, buildMode, deleteMode, updateGhostFromPointer]);

  // DOM canvas pointer listeners for zero-overhead placement ghost tracking & click stamping
  useEffect(() => {
    if (buildMode !== 'furnish' || !selectedCatalogFile || deleteMode) return;
    const dom = gl.domElement;
    let downPos: { x: number; y: number } | null = null;

    const onMove = (ev: PointerEvent) => {
      lastPointerClientRef.current = { x: ev.clientX, y: ev.clientY, shiftKey: ev.shiftKey };
      updateGhostFromPointer(ev.clientX, ev.clientY, ev.shiftKey);
    };

    const onDown = (ev: PointerEvent) => {
      if (ev.button === 2) {
        // Right-click exits catalog stamp mode back to Select/Move
        useHouseStore.getState().setSelectedCatalogFile(null);
        return;
      }
      if (ev.button === 0) {
        downPos = { x: ev.clientX, y: ev.clientY };
        updateGhostFromPointer(ev.clientX, ev.clientY, ev.shiftKey);
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.button !== 0 || !downPos) return;
      const travel = Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y);
      downPos = null;
      if (travel > 6) return; // Was an orbit camera drag, not a placement click

      const cur = useHouseStore.getState();
      if (cur.workspace !== 'build' || cur.buildMode !== 'furnish' || !cur.selectedCatalogFile || cur.deleteMode) {
        return;
      }
      updateGhostFromPointer(ev.clientX, ev.clientY, ev.shiftKey);
      const pose = activeGhostPoseRef.current;
      if (pose) {
        placeCatalogProp(cur.selectedCatalogFile, pose.position, pose.yawRad, pose.hostId);
      }
    };

    const onContext = (ev: MouseEvent) => {
      ev.preventDefault();
    };

    dom.addEventListener('pointermove', onMove);
    dom.addEventListener('pointerdown', onDown);
    dom.addEventListener('pointerup', onUp);
    dom.addEventListener('contextmenu', onContext);
    return () => {
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('pointerup', onUp);
      dom.removeEventListener('contextmenu', onContext);
    };
  }, [buildMode, selectedCatalogFile, deleteMode, gl, placeCatalogProp, updateGhostFromPointer]);

  // Direct pointer-drag relocation of placed props in Select/Move mode (ref-driven at 60fps, commits once on pointerup)
  const dragSessionRef = useRef<{
    propId: string;
    startClientX: number;
    startClientY: number;
    moved: boolean;
    origPos: readonly [number, number, number];
    origYaw: number;
    childOffsets: Array<{ id: string; relX: number; relY: number; relZ: number }>;
    excludeIds: Set<string>;
    latestPose: ResolvedPlacementPose | null;
  } | null>(null);

  useEffect(() => {
    const onWinMove = (ev: PointerEvent) => {
      const sess = dragSessionRef.current;
      if (!sess) return;
      const dist = Math.hypot(ev.clientX - sess.startClientX, ev.clientY - sess.startClientY);
      if (!sess.moved && dist < 4) return;
      sess.moved = true;

      const s = useHouseStore.getState();
      const prop = s.props.find((p) => p.id === sess.propId);
      if (!prop) return;
      const meta = getGlbCatalogItem(prop.file);
      const pose = projectScreenToPose(
        ev.clientX,
        ev.clientY,
        meta,
        0,
        ev.shiftKey,
        sess.excludeIds,
      );
      if (!pose) return;
      const effectiveYaw = pose.snappedToWall ? pose.yawRad : sess.origYaw;
      const nextPose: ResolvedPlacementPose = {
        position: pose.position,
        yawRad: effectiveYaw,
        hostId: pose.hostId,
      };
      sess.latestPose = nextPose;

      // Imperatively mutate Three.js Group refs directly (zero React/Zustand re-render during drag!)
      const hostGroup = propGroupsRef.current.get(sess.propId);
      if (hostGroup) {
        hostGroup.position.set(nextPose.position[0], nextPose.position[1], nextPose.position[2]);
        hostGroup.rotation.y = nextPose.yawRad;
      }
      const dYaw = nextPose.yawRad - sess.origYaw;
      const cosD = Math.cos(dYaw);
      const sinD = Math.sin(dYaw);
      for (const child of sess.childOffsets) {
        const cg = propGroupsRef.current.get(child.id);
        if (!cg) continue;
        const rx = child.relX * cosD + child.relZ * sinD;
        const rz = -child.relX * sinD + child.relZ * cosD;
        cg.position.set(
          nextPose.position[0] + rx,
          nextPose.position[1] + child.relY,
          nextPose.position[2] + rz,
        );
      }
      invalidate();
    };

    const onWinUp = () => {
      const sess = dragSessionRef.current;
      if (!sess) return;
      dragSessionRef.current = null;
      const orbit = controls as unknown as { enabled?: boolean } | null;
      if (orbit) orbit.enabled = true;

      if (sess.moved && sess.latestPose) {
        movePlacedProp(
          sess.propId,
          sess.latestPose.position,
          sess.latestPose.yawRad,
          sess.latestPose.hostId ?? null,
        );
      }
    };

    window.addEventListener('pointermove', onWinMove);
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinUp);
    return () => {
      window.removeEventListener('pointermove', onWinMove);
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinUp);
    };
  }, [controls, movePlacedProp, projectScreenToPose]);

  const handlePointerDownProp = useCallback(
    (e: ThreeEvent<PointerEvent>, prop: PlacedGlbProp) => {
      if (buildMode !== 'furnish') return;
      if (selectedCatalogFile) {
        // Let canvas DOM listener handle placement (e.g. stacking onto tabletops)
        return;
      }
      e.stopPropagation();
      if (e.nativeEvent.button !== 0) return;

      if (deleteMode) {
        removePropById(prop.id);
        return;
      }

      selectProp(prop.id);

      const orbit = controls as unknown as { enabled?: boolean } | null;
      if (orbit) orbit.enabled = false;

      const s = useHouseStore.getState();
      const children = s.props.filter((p) => p.hostId === prop.id);
      const excludeIds = new Set<string>([prop.id, ...children.map((c) => c.id)]);

      dragSessionRef.current = {
        propId: prop.id,
        startClientX: e.nativeEvent.clientX,
        startClientY: e.nativeEvent.clientY,
        moved: false,
        origPos: prop.position,
        origYaw: prop.yawRad,
        childOffsets: children.map((c) => ({
          id: c.id,
          relX: c.position[0] - prop.position[0],
          relY: c.position[1] - prop.position[1],
          relZ: c.position[2] - prop.position[2],
        })),
        excludeIds,
        latestPose: null,
      };
    },
    [buildMode, controls, deleteMode, removePropById, selectProp, selectedCatalogFile],
  );

  // Smooth exponential damping for live 3D placement ghost
  useFrame((state, delta) => {
    const ghost = ghostWrapRef.current;
    if (!ghost || !ghost.visible) return;
    const mp = easing.damp3(ghost.position, ghostTargetPosRef.current, 0.035, delta);
    const mq = easing.dampQ(ghost.quaternion, ghostTargetQuatRef.current, 0.035, delta);
    if (mp || mq) state.invalidate();
  });

  // Subtle room boundary ticks on active floorplan in Furnish mode
  const roomMarkers = useMemo(() => {
    if (buildMode !== 'furnish') return [];
    return analyzed.rooms.filter((r) => activeStorey === 'all' || r.storey <= activeStorey);
  }, [analyzed.rooms, buildMode, activeStorey]);

  const interactiveProps = buildMode === 'furnish' && !selectedCatalogFile;

  return (
    <group>
      {/* Subtle non-occluding room centroid crosshairs in Furnish mode */}
      {roomMarkers.map((r) => (
        <mesh
          key={r.roomId}
          position={[r.center[0], r.storeyY + 0.012, r.center[1]]}
          rotation={[-Math.PI * 0.5, 0, 0]}
          raycast={() => null}
        >
          <ringGeometry args={[0.14, 0.18, 16]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.35} depthWrite={false} />
        </mesh>
      ))}

      {props.map((prop) => (
        <PlacedPropInstance
          key={prop.id}
          prop={prop}
          isSelected={buildMode === 'furnish' && selectedPropId === prop.id}
          visible={isPropVisibleOnStorey(prop)}
          interactive={interactiveProps}
          registerGroup={registerGroup}
          onPointerDownProp={handlePointerDownProp}
          onRightClickProp={removePropById}
        />
      ))}

      {/* Live 3D ref-damped GLB placement ghost */}
      <group ref={ghostWrapRef} visible={false}>
        {ghostVisual && <primitive object={ghostVisual} />}
        {ghostWireGeo && (
          <lineSegments geometry={ghostWireGeo} renderOrder={16} raycast={() => null}>
            <lineBasicMaterial color="#38bdf8" transparent opacity={0.95} depthWrite={false} />
          </lineSegments>
        )}
      </group>

      {/* Clicking open ground in Furnish Select/Move mode deselects active prop */}
      {interactiveProps && selectedPropId && (
        <mesh
          rotation={[-Math.PI * 0.5, 0, 0]}
          position={[0, -0.02, 0]}
          onClick={(e) => {
            if (e.delta <= 5) {
              e.stopPropagation();
              selectProp(null);
            }
          }}
        >
          <planeGeometry args={[220, 220]} />
          <meshBasicMaterial colorWrite={false} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

export function getPieceStoreyIndex(piece: HousePiece): number {
  const {
    position: [, py],
  } = poseToFloat(piece.pose);
  if (piece.kind === 'Roof' || piece.kind === 'RoofTriangle') {
    return Math.max(0, Math.round((py - 3) / 3));
  }
  return Math.max(0, Math.round(py / 3));
}
