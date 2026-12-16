import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Bvh, OrbitControls } from '@react-three/drei';
import { easing } from 'maath';
import {
  SIDE_METRES,
  STOREY_METRES,
  instanceBatches,
  latticePose,
  planSettlement,
  poseToFloat,
  wrapYaw,
  type PieceKind,
  type Socket,
} from '@khr3/c12';
import type { C12SkinThemeId, HousePiece, RoofStyle, WallOpeningSpec } from '../types/houseSchema';
import { createRgb555CadMaterial } from '../engine/cad/rgb555Materials';
import {
  FOUNDATION_PLINTH_DEPTH_M,
  clampWallOpening,
  createC12GeometryLibrary,
  createC12MaterialLibrary,
  createEdgeSocketColliderGeo,
  createJointLocalPanelGeo,
  createParametricCutoutWallGeo,
  createRoofGeo,
} from '../engine/c12Geometries';
import {
  buildInteriorDynamicChildGeo,
  buildInteriorModuleStaticGeo,
  planC12Interiors,
  type InteriorArticulatedChild,
  type InteriorModuleKind,
  type PlannedInteriorCell,
} from '../engine/c12Interiors';
import { createSplineRoad, sameEdgePose } from '../engine/houseRecipes';
import { useHouseStore, useShallow } from '../engine/houseStore';
import { IS_SOFTWARE_GL } from '../engine/softwareGl';
import { listCompatibleSockets } from '../engine/webMcp';
import { PlacedPropsLayer, getPieceStoreyIndex } from './PlacedPropsLayer';
import { StudioEnv } from './StudioEnv';

type ListedHouseSocket = ReturnType<typeof listCompatibleSockets>[number];

// Pre-allocated module-level scratch math objects (zero GC inside useFrame / pointer loops)
const _ghostEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _tickDummy = new THREE.Object3D();
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();
const _axisUp = new THREE.Vector3(0, 1, 0);

function openingKey(raw?: WallOpeningSpec): string {
  const s = clampWallOpening(raw);
  return `${s.widthM}:${s.heightM}:${s.sillM}:${s.panelMode}`;
}

function applyPanelTransform(
  g: THREE.Group,
  progress: number,
  basePos: [number, number, number],
  yaw: number,
  isSash: boolean,
  isOverhead: boolean,
  isCasement: boolean,
  sashTravel: number,
): void {
  if (isSash) {
    g.position.set(basePos[0], basePos[1] + progress * sashTravel, basePos[2]);
    g.rotation.set(0, yaw, 0);
  } else if (isOverhead) {
    g.position.set(basePos[0], basePos[1], basePos[2]);
    g.rotation.set(progress * (Math.PI * 0.48), yaw, 0, 'YXZ');
  } else {
    const swingSign = isCasement ? -1 : 1;
    g.position.set(basePos[0], basePos[1], basePos[2]);
    g.rotation.set(0, yaw + swingSign * progress * (Math.PI * 0.48), 0);
  }
}

function CutawayPieceGroup({
  position,
  yaw,
  isWallLike,
  outwardNormal,
  cutawayMode,
  interactive,
  onHover,
  onClick,
  onRightClick,
  children,
}: {
  position: [number, number, number];
  yaw: number;
  isWallLike: boolean;
  outwardNormal: readonly [number, number] | null;
  cutawayMode: 'full' | 'cutaway' | 'plan';
  interactive: boolean;
  onHover: (e: ThreeEvent<PointerEvent>) => void;
  onClick: (e: ThreeEvent<MouseEvent>) => void;
  onRightClick: () => void;
  children: React.ReactNode;
}) {
  const groupRef = useRef<THREE.Group>(null);

  useFrame((state, delta) => {
    const g = groupRef.current;
    if (!g || !isWallLike) return;
    let goalScaleY = 1;
    if (cutawayMode === 'plan') {
      goalScaleY = 0.34;
    } else if (cutawayMode === 'cutaway' && outwardNormal) {
      const dx = state.camera.position.x - position[0];
      const dz = state.camera.position.z - position[2];
      const len = Math.hypot(dx, dz) || 1;
      const dot = (dx * outwardNormal[0] + dz * outwardNormal[1]) / len;
      goalScaleY = dot > 0.2 ? 0.14 : 1;
    }
    if (Math.abs(g.scale.y - goalScaleY) > 1e-3) {
      if (IS_SOFTWARE_GL) {
        g.scale.y = goalScaleY;
      } else {
        easing.damp(g.scale, 'y', goalScaleY, 0.09, delta);
        state.invalidate();
      }
    } else if (g.scale.y !== goalScaleY) {
      g.scale.y = goalScaleY;
    }
  });

  useEffect(() => {
    if (!isWallLike && groupRef.current && groupRef.current.scale.y !== 1) {
      groupRef.current.scale.y = 1;
    }
  }, [isWallLike]);

  return (
    <group
      ref={groupRef}
      position={position}
      rotation={[0, yaw, 0]}
      onPointerOver={interactive ? onHover : undefined}
      onPointerMove={interactive ? onHover : undefined}
      onClick={interactive ? onClick : undefined}
      onContextMenu={
        interactive
          ? (e) => {
              e.stopPropagation();
              e.nativeEvent.preventDefault();
              if (e.delta <= 4) onRightClick();
            }
          : undefined
      }
    >
      {children}
    </group>
  );
}

function ArticulatedPreviewLeaf({
  piece,
  pairedOpening,
  skinTheme,
  mat,
  skin,
  cutawayMode,
  outwardNormal,
  interactive,
  onHoverPiece,
  onClickPiece,
  onRightClickPiece,
}: {
  piece: HousePiece;
  pairedOpening?: WallOpeningSpec;
  skinTheme: C12SkinThemeId;
  mat: THREE.MeshStandardMaterial;
  skin?: THREE.Group;
  cutawayMode: 'full' | 'cutaway' | 'plan';
  outwardNormal: readonly [number, number] | null;
  interactive: boolean;
  onHoverPiece: (e: ThreeEvent<PointerEvent>, id: string) => void;
  onClickPiece: (e: ThreeEvent<MouseEvent>, id: string) => void;
  onRightClickPiece: (id: string) => void;
}) {
  const doorsOpen = useHouseStore((s) => s.doorsOpen);
  const pivotRef = useRef<THREE.Group>(null);
  const progressRef = useRef(doorsOpen ? 1 : 0);
  const opening = clampWallOpening(piece.opening ?? pairedOpening);
  const {
    position: [px, py, pz],
    yaw,
  } = poseToFloat(piece.pose);
  const isSash = opening.panelMode === 'sash';
  const isOverhead = opening.panelMode === 'overhead';
  const isCasement = opening.panelMode === 'casement';
  const leafH = Math.max(0.24, opening.heightM - 0.03);
  const sashTravel = Math.min(
    leafH * 0.44,
    Math.max(0.08, STOREY_METRES - (opening.sillM + opening.heightM * 0.56) - 0.06),
  );

  const geo = useMemo(
    () => createJointLocalPanelGeo(opening, skinTheme),
    [opening.widthM, opening.heightM, opening.sillM, opening.panelMode, skinTheme],
  );
  const clonedSkin = useMemo(() => (skin ? skin.clone(true) : null), [skin]);

  useEffect(() => {
    return () => {
      geo.dispose();
    };
  }, [geo]);

  const basePos = useMemo<[number, number, number]>(() => {
    if (isSash) {
      return [px, py + opening.sillM + 0.015 + leafH * 0.5, pz];
    }
    if (isOverhead) {
      return [px, py + opening.sillM + opening.heightM - 0.015, pz];
    }
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const hx = isCasement ? opening.widthM * 0.5 - 0.015 : -opening.widthM * 0.5 + 0.015;
    return [px + hx * c, py + opening.sillM + 0.015, pz - hx * s];
  }, [isCasement, isOverhead, isSash, leafH, opening.heightM, opening.sillM, opening.widthM, px, py, pz, yaw]);

  useLayoutEffect(() => {
    const g = pivotRef.current;
    if (g) applyPanelTransform(g, progressRef.current, basePos, yaw, isSash, isOverhead, isCasement, sashTravel);
  }, [basePos, yaw, isSash, isOverhead, isCasement, sashTravel]);

  useFrame((state, delta) => {
    const g = pivotRef.current;
    if (!g || opening.panelMode === 'open') return;
    if (cutawayMode === 'plan') {
      g.visible = false;
      return;
    }
    if (cutawayMode === 'cutaway' && outwardNormal) {
      const dx = state.camera.position.x - px;
      const dz = state.camera.position.z - pz;
      const len = Math.hypot(dx, dz) || 1;
      g.visible = (dx * outwardNormal[0] + dz * outwardNormal[1]) / len <= 0.2;
    } else {
      g.visible = true;
    }
    const target = useHouseStore.getState().doorsOpen ? 1 : 0;
    if (Math.abs(target - progressRef.current) < 1e-4) {
      if (progressRef.current !== target) {
        progressRef.current = target;
        applyPanelTransform(g, target, basePos, yaw, isSash, isOverhead, isCasement, sashTravel);
      }
      return;
    }
    easing.damp(progressRef, 'current', target, 0.11, delta);
    if (Math.abs(target - progressRef.current) < 1e-4) progressRef.current = target;
    applyPanelTransform(g, progressRef.current, basePos, yaw, isSash, isOverhead, isCasement, sashTravel);
    state.invalidate();
  });

  if (opening.panelMode === 'open') return null;

  return (
    <group
      ref={pivotRef}
      onPointerOver={interactive ? (e) => onHoverPiece(e, piece.id) : undefined}
      onPointerMove={interactive ? (e) => onHoverPiece(e, piece.id) : undefined}
      onClick={interactive ? (e) => onClickPiece(e, piece.id) : undefined}
      onContextMenu={
        interactive
          ? (e) => {
              e.stopPropagation();
              e.nativeEvent.preventDefault();
              if (e.delta <= 4) onRightClickPiece(piece.id);
            }
          : undefined
      }
    >
      {clonedSkin ? (
        <primitive object={clonedSkin} />
      ) : (
        <mesh geometry={geo} material={mat} castShadow receiveShadow />
      )}
    </group>
  );
}

function ArticulatedInteriorChildPreview({
  child,
  skinTheme,
  mat,
}: {
  child: InteriorArticulatedChild;
  skinTheme: C12SkinThemeId;
  mat: THREE.MeshStandardMaterial;
}) {
  const doorsOpen = useHouseStore((s) => s.doorsOpen);
  const pivotRef = useRef<THREE.Group>(null);
  const angleRef = useRef(doorsOpen && child.revoluteLimits ? child.revoluteLimits[1] : 0);

  const geo = useMemo(
    () => buildInteriorDynamicChildGeo(child.kind, child.size, skinTheme),
    [child.kind, child.size[0], child.size[1], child.size[2], skinTheme],
  );

  useEffect(() => {
    return () => geo.dispose();
  }, [geo]);

  useFrame((state, delta) => {
    const g = pivotRef.current;
    if (!g || !child.revoluteLimits) return;
    const goal = useHouseStore.getState().doorsOpen ? child.revoluteLimits[1] : child.revoluteLimits[0];
    if (Math.abs(goal - angleRef.current) < 1e-4) return;
    easing.damp(angleRef, 'current', goal, 0.12, delta);
    g.rotation.y = angleRef.current;
    state.invalidate();
  });

  return (
    <group ref={pivotRef} position={child.localPos}>
      <mesh geometry={geo} material={mat} castShadow receiveShadow raycast={() => null} />
    </group>
  );
}

function PlannedInteriorsPreview({
  cells,
  skinTheme,
  mat,
}: {
  cells: readonly PlannedInteriorCell[];
  skinTheme: C12SkinThemeId;
  mat: THREE.MeshStandardMaterial;
}) {
  const staticGeos = useMemo(() => {
    const map = new Map<InteriorModuleKind, THREE.BufferGeometry>();
    for (const c of cells) {
      if (!map.has(c.moduleKind)) {
        map.set(c.moduleKind, buildInteriorModuleStaticGeo(c.moduleKind, skinTheme));
      }
    }
    return map;
  }, [cells, skinTheme]);

  useEffect(() => {
    return () => {
      for (const g of staticGeos.values()) g.dispose();
    };
  }, [staticGeos]);

  if (cells.length === 0) return null;

  return (
    <group>
      {cells.map((cell) => {
        const geo = staticGeos.get(cell.moduleKind);
        if (!geo) return null;
        return (
          <group key={cell.id} position={cell.position} rotation={[0, cell.yaw, 0]}>
            <mesh geometry={geo} material={mat} castShadow receiveShadow raycast={() => null} />
            {cell.dynamicChildren.map((dyn) => (
              <ArticulatedInteriorChildPreview
                key={dyn.suffix}
                child={dyn}
                skinTheme={skinTheme}
                mat={mat}
              />
            ))}
          </group>
        );
      })}
    </group>
  );
}

type ActiveSnapTarget =
  | { mode: 'socket'; socket: Socket; key: string }
  | { mode: 'replace'; pieceId: string }
  | { mode: 'grid'; xM: number; zM: number };

function socketColliderKey(pieceId: string, kind: Socket['kind'], pos: [number, number, number]): string {
  return `${pieceId}:${kind}:${pos[0].toFixed(3)}:${pos[1].toFixed(3)}:${pos[2].toFixed(3)}`;
}

/**
 * Magnetic C12 cyclotomic ground-edge projection:
 * Projects any ground / foundation hover or tap `(x, z)` onto the best compatible open 3.000 m C12 edge socket
 * within capture range so square pads, equilateral triangle pads, and street tiles click-clack flush edge-to-edge.
 */
function findMagneticGroundSocket(
  x: number,
  z: number,
  sockets: readonly ListedHouseSocket[],
): ListedHouseSocket | null {
  let best: ListedHouseSocket | null = null;
  let bestScore = Infinity;

  for (const s of sockets) {
    if (s.kind !== 'edge') continue;
    if (Math.abs(s.position[1]) > 0.35) continue;

    const mx = s.position[0];
    const mz = s.position[2];
    // Outward unit normal in Three.js (+sin(yaw), +cos(yaw)) and along-edge tangent
    const nx = Math.sin(s.socketYaw);
    const nz = Math.cos(s.socketYaw);
    const tx = nz;
    const tz = -nx;

    const dx = x - mx;
    const dz = z - mz;
    const u = dx * tx + dz * tz;
    const v = dx * nx + dz * nz;
    const dCenter = Math.hypot(x - s.snapCenter[0], z - s.snapCenter[2]);

    if (Math.abs(u) > 2.4 || v < -1.35 || v > 3.85 || dCenter > 3.95) continue;

    const edgeOverhangPenalty = Math.max(0, Math.abs(u) - 1.48) * 0.7;
    const inwardPenalty = v < -0.15 ? Math.abs(v + 0.15) * 0.45 : 0;
    const score = dCenter + edgeOverhangPenalty + inwardPenalty;
    if (score < bestScore) {
      bestScore = score;
      best = s;
    }
  }

  return best;
}

/** Single-draw-call instanced C12 open-edge tick markers so cyclotomic snap edges read clearly without clutter. */
function OpenEdgeSocketTicks({ sockets }: { sockets: readonly ListedHouseSocket[] }) {
  const edgeSockets = useMemo(() => sockets.filter((s) => s.kind === 'edge'), [sockets]);
  const ref = useRef<THREE.InstancedMesh>(null);

  const tickGeo = useMemo(() => {
    const g = new THREE.BoxGeometry(0.46, 0.016, 0.055);
    g.computeBoundingSphere();
    return g;
  }, []);

  const tickMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#38bdf8',
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    [],
  );

  useEffect(() => {
    return () => {
      tickGeo.dispose();
      tickMat.dispose();
    };
  }, [tickGeo, tickMat]);

  useLayoutEffect(() => {
    const im = ref.current;
    if (!im || edgeSockets.length === 0) return;
    for (let i = 0; i < edgeSockets.length; i++) {
      const s = edgeSockets[i];
      const nx = Math.sin(s.socketYaw);
      const nz = Math.cos(s.socketYaw);
      _tickDummy.position.set(
        s.position[0] + nx * 0.05,
        s.position[1] + 0.018,
        s.position[2] + nz * 0.05,
      );
      _tickDummy.rotation.set(0, s.socketYaw, 0);
      _tickDummy.updateMatrix();
      im.setMatrixAt(i, _tickDummy.matrix);
    }
    im.count = edgeSockets.length;
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
  }, [edgeSockets]);

  if (edgeSockets.length === 0) return null;

  return (
    <instancedMesh
      ref={ref}
      args={[tickGeo, tickMat, Math.max(1, edgeSockets.length)]}
      frustumCulled={false}
      renderOrder={6}
      raycast={() => null}
    />
  );
}

function PaperBuildScene() {
  const invalidate = useThree((s) => s.invalidate);
  const {
    buildMode,
    cutawayMode,
    activeStorey,
    pieces,
    propsCount,
    selectedKind,
    snapSpin,
    openingDraft,
    roofStyle,
    skinTheme,
    interiorStyle,
    deleteMode,
    pieceSkins,
    snapPieceAtSocket,
    placeOnGroundGrid,
    clickExistingPiece,
    removePieceById,
  } = useHouseStore(
    useShallow((s) => ({
      buildMode: s.buildMode,
      cutawayMode: s.cutawayMode,
      activeStorey: s.activeStorey,
      pieces: s.pieces,
      propsCount: s.props.length,
      selectedKind: s.selectedKind,
      snapSpin: s.snapSpin,
      openingDraft: s.openingDraft,
      roofStyle: s.roofStyle,
      skinTheme: s.skinTheme,
      interiorStyle: s.interiorStyle,
      deleteMode: s.deleteMode,
      pieceSkins: s.pieceSkins,
      snapPieceAtSocket: s.snapPieceAtSocket,
      placeOnGroundGrid: s.placeOnGroundGrid,
      clickExistingPiece: s.clickExistingPiece,
      removePieceById: s.removePieceById,
    })),
  );
  const structureInteractive = buildMode === 'structure';

  const ghostGroupRef = useRef<THREE.Group>(null);
  const ghostTargetPosRef = useRef(new THREE.Vector3());
  const ghostTargetQuatRef = useRef(new THREE.Quaternion());
  const ghostVisibleRef = useRef(false);
  const activeSnapRef = useRef<ActiveSnapTarget | null>(null);

  const geos = useMemo(() => createC12GeometryLibrary(undefined, skinTheme), [skinTheme]);
  const mats = useMemo(() => createC12MaterialLibrary(skinTheme), [skinTheme]);
  const interiorMat = useMemo(
    () => createRgb555CadMaterial({ roughness: 0.68, metalness: 0.1, inkStrength: 0.28 }),
    [],
  );

  const ghostEdgeGeos = useMemo(() => {
    const out = {} as Record<PieceKind, THREE.EdgesGeometry>;
    (Object.keys(geos) as PieceKind[]).forEach((k) => {
      out[k] = new THREE.EdgesGeometry(geos[k], 24);
    });
    return out;
  }, [geos]);

  const edgeColliderGeo = useMemo(() => createEdgeSocketColliderGeo(), []);
  const planarSquareColliderGeo = useMemo(() => {
    const g = new THREE.BoxGeometry(SIDE_METRES - 0.08, 0.08, SIDE_METRES - 0.08);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }, []);

  const socketColliderMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        colorWrite: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    [],
  );

  const ghostMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#38bdf8',
        roughness: 0.42,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    [],
  );

  const roofGeos = useMemo(() => {
    const map: Record<string, { geo: THREE.BufferGeometry; edges: THREE.EdgesGeometry }> = {};
    for (const kind of ['Roof', 'RoofTriangle'] as const) {
      for (const style of ['shed', 'gable'] as RoofStyle[]) {
        const geo = createRoofGeo(kind, style, skinTheme);
        map[`${kind}:${style}`] = { geo, edges: new THREE.EdgesGeometry(geo, 24) };
      }
    }
    return map;
  }, [skinTheme]);

  useEffect(() => {
    return () => {
      Object.values(geos).forEach((g) => g.dispose());
      Object.values(ghostEdgeGeos).forEach((g) => g.dispose());
      Object.values(mats).forEach((m) => m.dispose());
      Object.values(roofGeos).forEach((r) => {
        r.geo.dispose();
        r.edges.dispose();
      });
    };
  }, [geos, ghostEdgeGeos, mats, roofGeos]);

  useEffect(() => {
    return () => {
      interiorMat.dispose();
      edgeColliderGeo.dispose();
      planarSquareColliderGeo.dispose();
      socketColliderMat.dispose();
      ghostMat.dispose();
    };
  }, [interiorMat, edgeColliderGeo, planarSquareColliderGeo, socketColliderMat, ghostMat]);

  const customCutouts = useMemo(() => {
    const map = new Map<string, THREE.BufferGeometry>();
    for (const p of pieces) {
      if (p.kind === 'Doorway' && p.opening) {
        const key = `${skinTheme}:${openingKey(p.opening)}`;
        if (!map.has(key)) {
          map.set(key, createParametricCutoutWallGeo(p.opening, skinTheme));
        }
      }
    }
    return map;
  }, [pieces, skinTheme]);

  useEffect(() => {
    return () => {
      for (const geo of customCutouts.values()) {
        geo.dispose();
      }
    };
  }, [customCutouts]);

  const draftCutout = useMemo(() => {
    if (selectedKind !== 'Doorway') return null;
    const geo = createParametricCutoutWallGeo(openingDraft, skinTheme);
    return { geo, edges: new THREE.EdgesGeometry(geo, 24) };
  }, [selectedKind, openingDraft, skinTheme]);

  useEffect(() => {
    return () => {
      draftCutout?.geo.dispose();
      draftCutout?.edges.dispose();
    };
  }, [draftCutout]);

  const plannedInteriors = useMemo(
    () =>
      propsCount > 0 || buildMode === 'furnish'
        ? []
        : planC12Interiors(pieces, interiorStyle, skinTheme),
    [pieces, interiorStyle, skinTheme, propsCount, buildMode],
  );

  // Compute outward unit normal [nx, nz] for exterior perimeter walls (null for interior partition walls)
  const wallOutwardNormals = useMemo(() => {
    const slabs = pieces.filter(
      (p) =>
        p.kind === 'FoundationSquare' ||
        p.kind === 'FoundationTriangle' ||
        p.kind === 'Floor' ||
        p.kind === 'FloorTriangle',
    );
    const map = new Map<string, readonly [number, number] | null>();
    for (const p of pieces) {
      if (p.kind !== 'Wall' && p.kind !== 'Doorway' && p.kind !== 'DoorLeaf') continue;
      const {
        position: [wx, wy, wz],
        yaw,
      } = poseToFloat(p.pose);
      const nx = Math.sin(yaw);
      const nz = Math.cos(yaw);
      let sidePlus = false;
      let sideMinus = false;
      for (const sl of slabs) {
        const [sx, sy, sz] = poseToFloat(sl.pose).position;
        if (Math.abs(sy - wy) > 0.45) continue;
        const dx = sx - wx;
        const dz = sz - wz;
        if (Math.hypot(dx, dz) > 1.85) continue;
        const proj = dx * nx + dz * nz;
        if (proj > 0.25) sidePlus = true;
        else if (proj < -0.25) sideMinus = true;
      }
      if (sidePlus && !sideMinus) {
        map.set(p.id, [-nx, -nz]);
      } else if (sideMinus && !sidePlus) {
        map.set(p.id, [nx, nz]);
      } else {
        map.set(p.id, null);
      }
    }
    return map;
  }, [pieces]);

  const sockets = useMemo(
    () => (!structureInteractive || deleteMode ? [] : listCompatibleSockets(selectedKind)),
    [pieces, selectedKind, snapSpin, deleteMode, structureInteractive],
  );

  const isGroundKind =
    selectedKind === 'FoundationSquare' ||
    selectedKind === 'FoundationTriangle' ||
    selectedKind === 'Street';

  // Idiomatic R3F ref damping for placement ghost (zero setState on pointermove / frame)
  useFrame((state, delta) => {
    const ghost = ghostGroupRef.current;
    if (!ghost || !ghost.visible) return;
    const mp = easing.damp3(ghost.position, ghostTargetPosRef.current, 0.038, delta);
    const mq = easing.dampQ(ghost.quaternion, ghostTargetQuatRef.current, 0.038, delta);
    if (mp || mq) state.invalidate();
  });

  const showGhost = (pos: [number, number, number], yaw: number, target: ActiveSnapTarget) => {
    const ghost = ghostGroupRef.current;
    if (!ghost) return;
    ghostTargetPosRef.current.set(pos[0], pos[1], pos[2]);
    _ghostEuler.set(0, yaw, 0);
    ghostTargetQuatRef.current.setFromEuler(_ghostEuler);

    if (!ghostVisibleRef.current || !ghost.visible || IS_SOFTWARE_GL) {
      ghost.position.copy(ghostTargetPosRef.current);
      ghost.quaternion.copy(ghostTargetQuatRef.current);
      ghost.visible = true;
      ghostVisibleRef.current = true;
    }
    activeSnapRef.current = target;
    invalidate();
  };

  const hideGhost = () => {
    const wasVisible = Boolean(ghostGroupRef.current?.visible);
    if (ghostGroupRef.current) ghostGroupRef.current.visible = false;
    ghostVisibleRef.current = false;
    activeSnapRef.current = null;
    if (wasVisible) invalidate();
  };

  const resolveGroundTargetAt = (x: number, z: number): {
    pos: [number, number, number];
    yaw: number;
    target: ActiveSnapTarget;
  } => {
    const mag = findMagneticGroundSocket(x, z, sockets);
    if (mag) {
      const sKey = socketColliderKey(mag.pieceId, mag.kind, mag.position);
      return {
        pos: mag.snapCenter,
        yaw: mag.snapYaw,
        target: { mode: 'socket', socket: mag.socket, key: sKey },
      };
    }
    const pose = latticePose(
      Math.round(x / SIDE_METRES) * 12,
      Math.round(z / SIDE_METRES) * 12,
      wrapYaw(snapSpin),
    );
    const fl = poseToFloat(pose);
    return {
      pos: fl.position,
      yaw: fl.yaw,
      target: { mode: 'grid', xM: x, zM: z },
    };
  };

  // Re-evaluate active ghost immediately when Q/E spin, selected tool, or piece list updates
  useEffect(() => {
    if (!structureInteractive || deleteMode) {
      hideGhost();
      return;
    }
    const cur = activeSnapRef.current;
    if (!cur) return;
    if (cur.mode === 'socket') {
      const match = sockets.find((s) => socketColliderKey(s.pieceId, s.kind, s.position) === cur.key);
      if (match) {
        showGhost(match.snapCenter, match.snapYaw, { mode: 'socket', socket: match.socket, key: cur.key });
      } else {
        hideGhost();
      }
    } else if (cur.mode === 'grid') {
      if (!isGroundKind) {
        hideGhost();
      } else {
        const resolved = resolveGroundTargetAt(cur.xM, cur.zM);
        showGhost(resolved.pos, resolved.yaw, resolved.target);
      }
    } else if (cur.mode === 'replace') {
      if (
        selectedKind !== 'Wall' &&
        selectedKind !== 'Doorway' &&
        selectedKind !== 'Roof' &&
        selectedKind !== 'RoofTriangle'
      ) {
        hideGhost();
      }
    }
  }, [deleteMode, isGroundKind, selectedKind, snapSpin, sockets, structureInteractive]);

  const handleHoverSocket = (e: ThreeEvent<PointerEvent>, s: ListedHouseSocket, sKey: string) => {
    e.stopPropagation();
    if (deleteMode) {
      hideGhost();
      return;
    }
    showGhost(s.snapCenter, s.snapYaw, { mode: 'socket', socket: s.socket, key: sKey });
  };

  const handleHoverPiece = (e: ThreeEvent<PointerEvent>, hitId: string) => {
    e.stopPropagation();
    if (deleteMode) {
      hideGhost();
      return;
    }

    const hit = pieces.find((p) => p.id === hitId);
    if (hit && isGroundKind) {
      const mag = findMagneticGroundSocket(e.point.x, e.point.z, sockets);
      if (mag) {
        const sKey = socketColliderKey(mag.pieceId, mag.kind, mag.position);
        showGhost(mag.snapCenter, mag.snapYaw, { mode: 'socket', socket: mag.socket, key: sKey });
        return;
      }
    }

    if (hit && (selectedKind === 'Doorway' || selectedKind === 'Wall')) {
      if (hit.kind === 'Wall' || hit.kind === 'Doorway' || hit.kind === 'DoorLeaf') {
        if (selectedKind === 'Doorway' || hit.kind !== 'Wall') {
          const hitFloat = poseToFloat(hit.pose);
          showGhost(hitFloat.position, hitFloat.yaw, { mode: 'replace', pieceId: hit.id });
          return;
        }
      }
    } else if (hit && (selectedKind === 'Roof' || selectedKind === 'RoofTriangle') && hit.kind === selectedKind) {
      const yawStep = selectedKind === 'Roof' ? 3 : 4;
      const previewFloat = poseToFloat({ pos: hit.pose.pos, yaw: wrapYaw(hit.pose.yaw + yawStep * snapSpin) });
      showGhost(previewFloat.position, previewFloat.yaw, { mode: 'replace', pieceId: hit.id });
      return;
    }

    hideGhost();
  };

  const handleHoverGround = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (deleteMode || !isGroundKind) {
      hideGhost();
      return;
    }
    const resolved = resolveGroundTargetAt(e.point.x, e.point.z);
    showGhost(resolved.pos, resolved.yaw, resolved.target);
  };

  const handlePieceClick = (e: ThreeEvent<MouseEvent>, clickedPieceId: string) => {
    e.stopPropagation();
    if (e.delta > 5) return;
    if (deleteMode) {
      removePieceById(clickedPieceId);
      return;
    }

    if (isGroundKind) {
      const mag = findMagneticGroundSocket(e.point.x, e.point.z, sockets);
      if (mag) {
        snapPieceAtSocket(mag.socket);
        return;
      }
      if (activeSnapRef.current?.mode === 'socket') {
        snapPieceAtSocket(activeSnapRef.current.socket);
        return;
      }
    }

    if (activeSnapRef.current?.mode === 'replace') {
      clickExistingPiece(activeSnapRef.current.pieceId);
      return;
    }

    // Direct 1-tap touch replacement support without prior hover
    const hit = pieces.find((p) => p.id === clickedPieceId);
    if (hit) {
      if (
        (selectedKind === 'Doorway' && (hit.kind === 'Wall' || hit.kind === 'Doorway' || hit.kind === 'DoorLeaf')) ||
        (selectedKind === 'Wall' && (hit.kind === 'Doorway' || hit.kind === 'DoorLeaf')) ||
        ((selectedKind === 'Roof' || selectedKind === 'RoofTriangle') && hit.kind === selectedKind)
      ) {
        clickExistingPiece(hit.id);
      }
    }
  };

  const handleGroundClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > 5 || deleteMode || !isGroundKind) return;
    const resolved = resolveGroundTargetAt(e.point.x, e.point.z);
    if (resolved.target.mode === 'socket') {
      snapPieceAtSocket(resolved.target.socket);
    } else if (resolved.target.mode === 'grid') {
      placeOnGroundGrid(resolved.target.xM, resolved.target.zM);
    }
  };

  const activeRoofEntry =
    (selectedKind === 'Roof' || selectedKind === 'RoofTriangle') && roofStyle !== 'flat'
      ? roofGeos[`${selectedKind}:${roofStyle}`]
      : undefined;
  const activeGhostGeo =
    selectedKind === 'Doorway' && draftCutout
      ? draftCutout.geo
      : activeRoofEntry
        ? activeRoofEntry.geo
        : geos[selectedKind];
  const activeGhostEdges =
    selectedKind === 'Doorway' && draftCutout
      ? draftCutout.edges
      : activeRoofEntry
        ? activeRoofEntry.edges
        : ghostEdgeGeos[selectedKind];
  const planarColliderGeo =
    selectedKind === 'FloorTriangle' || selectedKind === 'RoofTriangle'
      ? geos.FloorTriangle
      : planarSquareColliderGeo;

  const groundVisualY = -FOUNDATION_PLINTH_DEPTH_M - 0.004;

  return (
    <group>
      {/* Visual ground plane strictly below foundation plinths (`y = -0.224m`) — zero deck Z-fighting */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, groundVisualY, 0]} receiveShadow raycast={() => null}>
        <planeGeometry args={[260, 260]} />
        <meshStandardMaterial color="#121418" roughness={0.96} />
      </mesh>
      <gridHelper
        args={[96, 32, '#28303d', '#181c24']}
        position={[0, groundVisualY + 0.002, 0]}
        raycast={() => null}
      />

      {/* Invisible exact C12 y = 0.000 construction datum raycast plane (active only in Structure mode) */}
      {structureInteractive && (
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0, 0]}
          material={socketColliderMat}
          onPointerOver={handleHoverGround}
          onPointerMove={handleHoverGround}
          onPointerOut={() => {
            if (activeSnapRef.current?.mode === 'grid') hideGhost();
          }}
          onClick={handleGroundClick}
        >
          <planeGeometry args={[180, 180]} />
        </mesh>
      )}

      {pieces.map((p) => {
        const isRoof = p.kind === 'Roof' || p.kind === 'RoofTriangle';
        if (isRoof && cutawayMode !== 'full') return null;
        const pieceStorey = getPieceStoreyIndex(p);
        if (activeStorey !== 'all' && pieceStorey > activeStorey) return null;

        if (p.kind === 'DoorLeaf') {
          const paired = pieces.find((q) => q.kind === 'Doorway' && sameEdgePose(q.pose, p.pose));
          return (
            <ArticulatedPreviewLeaf
              key={p.id}
              piece={p}
              pairedOpening={paired?.opening}
              skinTheme={skinTheme}
              mat={mats.DoorLeaf}
              skin={pieceSkins.DoorLeaf}
              cutawayMode={cutawayMode}
              outwardNormal={wallOutwardNormals.get(p.id) ?? null}
              interactive={structureInteractive}
              onHoverPiece={handleHoverPiece}
              onClickPiece={handlePieceClick}
              onRightClickPiece={removePieceById}
            />
          );
        }

        const { position, yaw } = poseToFloat(p.pose);
        const skin = pieceSkins[p.kind];
        const cutout =
          p.kind === 'Doorway' && p.opening
            ? customCutouts.get(`${skinTheme}:${openingKey(p.opening)}`)
            : undefined;
        const pitchedRoof =
          (p.kind === 'Roof' || p.kind === 'RoofTriangle') && p.roofStyle && p.roofStyle !== 'flat'
            ? roofGeos[`${p.kind}:${p.roofStyle}`]
            : undefined;
        const geo = cutout ? cutout : pitchedRoof ? pitchedRoof.geo : geos[p.kind];
        const isWallLike = p.kind === 'Wall' || p.kind === 'Doorway';

        return (
          <CutawayPieceGroup
            key={p.id}
            position={position}
            yaw={yaw}
            isWallLike={isWallLike}
            outwardNormal={isWallLike ? (wallOutwardNormals.get(p.id) ?? null) : null}
            cutawayMode={cutawayMode}
            interactive={structureInteractive}
            onHover={(e) => handleHoverPiece(e, p.id)}
            onClick={(e) => handlePieceClick(e, p.id)}
            onRightClick={() => removePieceById(p.id)}
          >
            {skin ? (
              <CloneView group={skin} />
            ) : (
              <mesh geometry={geo} material={mats[p.kind]} castShadow receiveShadow />
            )}
          </CutawayPieceGroup>
        );
      })}

      <PlannedInteriorsPreview cells={plannedInteriors} skinTheme={skinTheme} mat={interiorMat} />

      <PlacedPropsLayer pieces={pieces} />

      {structureInteractive && !deleteMode && <OpenEdgeSocketTicks sockets={sockets} />}

      {/* Invisible oriented socket-face / edge-strip raycast colliders */}
      {structureInteractive &&
        !deleteMode &&
        sockets.map((s) => {
          const sKey = socketColliderKey(s.pieceId, s.kind, s.position);
          if (s.kind === 'edge') {
            return (
              <mesh
                key={sKey}
                geometry={edgeColliderGeo}
                material={socketColliderMat}
                position={s.position}
                rotation={[0, s.socketYaw, 0]}
                onPointerOver={(e) => handleHoverSocket(e, s, sKey)}
                onPointerMove={(e) => handleHoverSocket(e, s, sKey)}
                onPointerOut={() => {
                  if (
                    !isGroundKind &&
                    activeSnapRef.current?.mode === 'socket' &&
                    activeSnapRef.current.key === sKey
                  ) {
                    hideGhost();
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (e.delta <= 5 && !deleteMode) snapPieceAtSocket(s.socket);
                }}
              />
            );
          }
          return (
            <mesh
              key={sKey}
              geometry={planarColliderGeo}
              material={socketColliderMat}
              position={[s.snapCenter[0], s.snapCenter[1] + (s.kind === 'cell' ? 0.04 : 0.02), s.snapCenter[2]]}
              rotation={[0, s.snapYaw, 0]}
              onPointerOver={(e) => handleHoverSocket(e, s, sKey)}
              onPointerMove={(e) => handleHoverSocket(e, s, sKey)}
              onPointerOut={() => {
                if (activeSnapRef.current?.mode === 'socket' && activeSnapRef.current.key === sKey) {
                  hideGhost();
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (e.delta <= 5 && !deleteMode) snapPieceAtSocket(s.socket);
              }}
            />
          );
        })}

      <group ref={ghostGroupRef} visible={false}>
        <mesh geometry={activeGhostGeo} material={ghostMat} renderOrder={12} raycast={() => null} />
        <lineSegments geometry={activeGhostEdges} renderOrder={13} raycast={() => null}>
          <lineBasicMaterial color="#7dd3fc" transparent opacity={0.88} depthWrite={false} />
        </lineSegments>
      </group>
    </group>
  );
}

function CloneView({ group }: { group: THREE.Group }) {
  const cloned = useMemo(() => group.clone(true), [group]);
  return <primitive object={cloned} />;
}

function ImportStageScene() {
  const { importedScene, selectedNodeName, nodeTags, selectImportedNode } = useHouseStore(
    useShallow((s) => ({
      importedScene: s.importedScene,
      selectedNodeName: s.selectedNodeName,
      nodeTags: s.nodeTags,
      selectImportedNode: s.selectImportedNode,
    })),
  );

  const selectedOverlay = useMemo(() => {
    if (!importedScene || !selectedNodeName) return null;
    const obj = importedScene.getObjectByName(selectedNodeName) as THREE.Mesh | undefined;
    if (!obj) return null;
    const tag = nodeTags[selectedNodeName];
    const dir = new THREE.Vector3(...(tag?.axis ?? [0, 1, 0]));
    if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
    dir.normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(_axisUp, dir);

    let boxEdges: THREE.EdgesGeometry | null = null;
    if (obj.geometry) {
      obj.geometry.computeBoundingBox();
      const bb = obj.geometry.boundingBox;
      if (bb && !bb.isEmpty()) {
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        bb.getSize(size);
        bb.getCenter(center);
        const bg = new THREE.BoxGeometry(
          Math.max(0.05, size.x + 0.02),
          Math.max(0.05, size.y + 0.02),
          Math.max(0.05, size.z + 0.02),
        );
        bg.translate(center.x, center.y, center.z);
        boxEdges = new THREE.EdgesGeometry(bg);
        bg.dispose();
      }
    }
    return {
      pos: obj.position.toArray() as [number, number, number],
      quat,
      showAxis: Boolean(tag && tag.bodyMode === 'dynamic' && tag.jointKind !== 'none' && tag.jointKind !== 'fixed'),
      boxEdges,
    };
  }, [importedScene, selectedNodeName, nodeTags]);

  useEffect(() => {
    return () => {
      selectedOverlay?.boxEdges?.dispose();
    };
  }, [selectedOverlay]);

  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.006, 0]} receiveShadow raycast={() => null}>
        <planeGeometry args={[120, 120]} />
        <meshStandardMaterial color="#121418" roughness={0.96} />
      </mesh>
      <gridHelper args={[36, 12, '#475569', '#1e293b']} position={[0, -0.003, 0]} />
      <mesh position={[0, 0.002, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[SIDE_METRES, SIDE_METRES]} />
        <meshBasicMaterial color="#38bdf8" wireframe transparent opacity={0.35} depthWrite={false} />
      </mesh>

      {importedScene && (
        <group
          onClick={(e) => {
            e.stopPropagation();
            if (e.delta <= 5 && e.object.name) {
              selectImportedNode(e.object.name);
            }
          }}
        >
          <primitive object={importedScene} />
        </group>
      )}

      {selectedOverlay && (
        <group position={selectedOverlay.pos}>
          {selectedOverlay.boxEdges && (
            <lineSegments geometry={selectedOverlay.boxEdges} raycast={() => null}>
              <lineBasicMaterial color="#38bdf8" transparent opacity={0.85} />
            </lineSegments>
          )}
          {selectedOverlay.showAxis && (
            <group quaternion={selectedOverlay.quat}>
              <mesh position={[0, 0.55, 0]} raycast={() => null}>
                <cylinderGeometry args={[0.02, 0.02, 1.1, 8]} />
                <meshBasicMaterial color="#38bdf8" />
              </mesh>
              <mesh position={[0, 1.15, 0]} raycast={() => null}>
                <coneGeometry args={[0.06, 0.16, 10]} />
                <meshBasicMaterial color="#38bdf8" />
              </mesh>
            </group>
          )}
        </group>
      )}
    </group>
  );
}

function InstancedPieceBatch({
  geo,
  mat,
  matrices,
  count,
}: {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  matrices: Float32Array;
  count: number;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useEffect(() => {
    const im = ref.current;
    if (!im) return;
    im.instanceMatrix.array.set(matrices);
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
  }, [matrices, count]);

  return <instancedMesh ref={ref} args={[geo, mat, count]} frustumCulled={false} castShadow receiveShadow />;
}

function SettlementStageScene() {
  const { settlementTier, settlementSeed, roadCurveM, skinTheme } = useHouseStore(
    useShallow((s) => ({
      settlementTier: s.settlementTier,
      settlementSeed: s.settlementSeed,
      roadCurveM: s.roadCurveM,
      skinTheme: s.skinTheme,
    })),
  );

  const geos = useMemo(() => createC12GeometryLibrary(undefined, skinTheme), [skinTheme]);
  const mats = useMemo(() => createC12MaterialLibrary(skinTheme), [skinTheme]);

  useEffect(() => {
    return () => {
      Object.values(geos).forEach((g) => g.dispose());
      Object.values(mats).forEach((m) => m.dispose());
    };
  }, [geos, mats]);

  const { batches, roadGeo } = useMemo(() => {
    const road = createSplineRoad(720, roadCurveM, 4.5);
    const plan = planSettlement(road, settlementTier, settlementSeed);
    const b = instanceBatches(plan.pieces);

    const roadY = -FOUNDATION_PLINTH_DEPTH_M + 0.012;
    const segs = 96;
    const pos = new Float32Array((segs + 1) * 2 * 3);
    const idx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const sample = road.at((i / segs) * road.length);
      const lx = sample.left[0] * road.halfWidth;
      const lz = sample.left[2] * road.halfWidth;
      const v = i * 2;
      pos[v * 3] = sample.pos[0] + lx;
      pos[v * 3 + 1] = roadY;
      pos[v * 3 + 2] = sample.pos[2] + lz;
      pos[(v + 1) * 3] = sample.pos[0] - lx;
      pos[(v + 1) * 3 + 1] = roadY;
      pos[(v + 1) * 3 + 2] = sample.pos[2] - lz;
      if (i < segs) {
        idx.push(v, v + 1, v + 3, v, v + 3, v + 2);
      }
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    rg.setIndex(idx);
    rg.computeVertexNormals();
    return { batches: b, roadGeo: rg };
  }, [settlementTier, settlementSeed, roadCurveM]);

  useEffect(() => {
    return () => roadGeo.dispose();
  }, [roadGeo]);

  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -FOUNDATION_PLINTH_DEPTH_M - 0.012, 0]} receiveShadow>
        <planeGeometry args={[1400, 1400]} />
        <meshStandardMaterial color="#131619" roughness={0.96} />
      </mesh>
      <mesh geometry={roadGeo} receiveShadow>
        <meshStandardMaterial
          color="#24272d"
          roughness={0.92}
          side={THREE.DoubleSide}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      </mesh>
      {batches.map((b) => (
        <InstancedPieceBatch
          key={`${b.kind}_${b.count}`}
          geo={geos[b.kind]}
          mat={mats[b.kind]}
          matrices={b.matrices}
          count={b.count}
        />
      ))}
    </group>
  );
}

function WorkspaceCameraFraming({ workspace }: { workspace: string }) {
  const { camera, controls, invalidate } = useThree();
  const activeTransitionRef = useRef(false);
  const prevCutawayRef = useRef<string>('full');
  const { cutawayMode, activeStorey } = useHouseStore(
    useShallow((s) => ({
      cutawayMode: s.cutawayMode,
      activeStorey: s.activeStorey,
    })),
  );

  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.near = workspace === 'settlement' ? 0.6 : 0.2;
    cam.far = workspace === 'settlement' ? 2200 : 480;
    cam.updateProjectionMatrix();

    if (workspace === 'settlement') {
      _camGoalPos.set(62, 46, 78);
      _camGoalTarget.set(0, 0, 0);
      activeTransitionRef.current = true;
    } else if (workspace === 'import') {
      _camGoalPos.set(5.5, 4.2, 6.8);
      _camGoalTarget.set(0, 1.3, 0);
      activeTransitionRef.current = true;
    } else {
      const pieces = useHouseStore.getState().pieces;
      let minX = -3;
      let maxX = 3;
      let minZ = -3;
      let maxZ = 3;
      if (pieces.length > 0) {
        minX = Infinity;
        maxX = -Infinity;
        minZ = Infinity;
        maxZ = -Infinity;
        for (const p of pieces) {
          const [px, , pz] = poseToFloat(p.pose).position;
          if (px - 1.5 < minX) minX = px - 1.5;
          if (px + 1.5 > maxX) maxX = px + 1.5;
          if (pz - 1.5 < minZ) minZ = pz - 1.5;
          if (pz + 1.5 > maxZ) maxZ = pz + 1.5;
        }
      }
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const span = Math.max(6, maxX - minX, maxZ - minZ);
      const focusY = typeof activeStorey === 'number' ? activeStorey * 3.0 + 0.6 : 1.2;

      if (cutawayMode === 'plan') {
        _camGoalPos.set(cx, focusY + Math.max(12.5, span * 1.18), cz + 2.2);
        _camGoalTarget.set(cx, focusY, cz);
        activeTransitionRef.current = true;
      } else if (prevCutawayRef.current === 'plan' || prevCutawayRef.current !== cutawayMode) {
        if (prevCutawayRef.current === 'plan') {
          _camGoalPos.set(cx + 8.8, focusY + 6.8, cz + 10.6);
          _camGoalTarget.set(cx, focusY, cz);
          activeTransitionRef.current = true;
        }
      } else {
        _camGoalPos.set(9.2, 7.2, 11.4);
        _camGoalTarget.set(0, 1.3, 0);
        activeTransitionRef.current = true;
      }
      prevCutawayRef.current = cutawayMode;
    }

    if (activeTransitionRef.current && IS_SOFTWARE_GL) {
      camera.position.copy(_camGoalPos);
      const orbit = controls as unknown as { target?: THREE.Vector3; update?: () => void } | null;
      if (orbit?.target) {
        orbit.target.copy(_camGoalTarget);
        orbit.update?.();
      } else {
        camera.lookAt(_camGoalTarget);
      }
      activeTransitionRef.current = false;
    }
    invalidate();
  }, [workspace, cutawayMode, activeStorey, camera, controls, invalidate]);

  useEffect(() => {
    const orbit = controls as unknown as THREE.EventDispatcher<{ start: object }> | null;
    if (!orbit || typeof orbit.addEventListener !== 'function') return;
    const cancel = () => {
      activeTransitionRef.current = false;
    };
    orbit.addEventListener('start', cancel);
    return () => {
      orbit.removeEventListener('start', cancel);
    };
  }, [controls]);

  useFrame((state, delta) => {
    if (!activeTransitionRef.current) return;
    const movingCam = easing.damp3(camera.position, _camGoalPos, 0.16, delta);
    const orbit = controls as unknown as { target?: THREE.Vector3; update?: () => void } | null;
    let movingTarget = false;
    if (orbit?.target) {
      movingTarget = easing.damp3(orbit.target, _camGoalTarget, 0.16, delta);
      orbit.update?.();
    }
    if (!movingCam && !movingTarget) {
      activeTransitionRef.current = false;
    } else {
      state.invalidate();
    }
  });

  return null;
}

export function BuildViewport() {
  const workspace = useHouseStore((s) => s.workspace);

  return (
    <div className="relative flex-1 w-full h-full">
      <Canvas
        frameloop={IS_SOFTWARE_GL ? 'demand' : 'always'}
        shadows={!IS_SOFTWARE_GL}
        dpr={IS_SOFTWARE_GL ? 1 : [1, 1.75]}
        camera={{
          fov: 45,
          near: 0.2,
          far: 480,
          position: [9.2, 7.2, 11.4],
        }}
        gl={{
          antialias: !IS_SOFTWARE_GL,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.04,
        }}
      >
        <color attach="background" args={['#0b0d11']} />
        <fog
          attach="fog"
          args={['#0b0d11', workspace === 'settlement' ? 95 : 52, workspace === 'settlement' ? 620 : 210]}
        />
        <StudioEnv intensity={0.72} />
        <hemisphereLight args={['#a5c8ff', '#2a241c', 0.52]} />
        <directionalLight
          position={[18, 28, 16]}
          color="#fff4e4"
          intensity={1.42}
          castShadow={!IS_SOFTWARE_GL}
          shadow-mapSize={[2048, 2048]}
          shadow-bias={-0.0005}
          shadow-normalBias={0.025}
          shadow-camera-near={1}
          shadow-camera-far={workspace === 'settlement' ? 280 : 96}
          shadow-camera-left={workspace === 'settlement' ? -110 : -28}
          shadow-camera-right={workspace === 'settlement' ? 110 : 28}
          shadow-camera-top={workspace === 'settlement' ? 110 : 28}
          shadow-camera-bottom={workspace === 'settlement' ? -110 : -28}
        />
        <directionalLight position={[-16, 14, -18]} color="#b8d4ff" intensity={0.34} />

        <Bvh firstHitOnly>
          {workspace === 'build' && <PaperBuildScene />}
          {workspace === 'import' && <ImportStageScene />}
          {workspace === 'settlement' && <SettlementStageScene />}
        </Bvh>

        <OrbitControls
          makeDefault
          enableDamping={!IS_SOFTWARE_GL}
          dampingFactor={0.08}
          maxPolarAngle={Math.PI * 0.495}
          minDistance={1.5}
          maxDistance={workspace === 'settlement' ? 900 : 120}
        />
        <WorkspaceCameraFraming workspace={workspace} />
      </Canvas>
    </div>
  );
}
