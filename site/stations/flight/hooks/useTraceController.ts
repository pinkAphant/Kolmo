import { useCallback, useEffect, useRef, useState } from 'react';
import type * as THREE from 'three';
import { buildHighPolyGuideBvh, type HighPolyGuideBvh } from '../engine/bvhSurfaceSnap';
import {
  createEmptyTraceState,
  cycleSharedRingEdge,
  findOrAddTraceVertex,
  RING_SEQUENCE,
  sealDraftPanel,
  type TraceShellState,
} from '../engine/shellTracer';

interface TraceHistorySnapshot {
  traceState: TraceShellState;
  stepIdx: number;
}

const MAX_TRACE_HISTORY = 60;

export function useTraceController(proceduralRoot: THREE.Group) {
  const guideRef = useRef<HighPolyGuideBvh | null>(null);
  const [guideVersion, setGuideVersion] = useState(0);
  const [wallThicknessCm, setWallThicknessCm] = useState(4);
  const [ghostOpacity, setGhostOpacity] = useState(0.28);

  const currentRef = useRef<TraceHistorySnapshot>({
    traceState: createEmptyTraceState(),
    stepIdx: 0,
  });
  const undoStackRef = useRef<TraceHistorySnapshot[]>([]);
  const redoStackRef = useRef<TraceHistorySnapshot[]>([]);

  const [historyView, setHistoryView] = useState<{
    current: TraceHistorySnapshot;
    canUndo: boolean;
    canRedo: boolean;
  }>({
    current: currentRef.current,
    canUndo: false,
    canRedo: false,
  });

  const syncView = useCallback(() => {
    setHistoryView({
      current: currentRef.current,
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
    });
  }, []);

  const commit = useCallback(
    (next: TraceHistorySnapshot) => {
      undoStackRef.current.push(currentRef.current);
      if (undoStackRef.current.length > MAX_TRACE_HISTORY) {
        undoStackRef.current.shift();
      }
      redoStackRef.current.length = 0;
      currentRef.current = next;
      syncView();
    },
    [syncView]
  );

  useEffect(() => () => guideRef.current?.dispose(), []);

  const loadGuideFromObject = useCallback(
    (root: THREE.Object3D, opts: { rotDeg: [number, number, number]; targetLengthM: number; maxTargetTris?: number }) => {
      guideRef.current?.dispose();
      const bvh = buildHighPolyGuideBvh(root, opts);
      bvh.setGhostOpacity(ghostOpacity);
      guideRef.current = bvh;
      setGuideVersion((v) => v + 1);
      return bvh;
    },
    [ghostOpacity]
  );

  const useProceduralAsGuide = useCallback(() => {
    loadGuideFromObject(proceduralRoot, { rotDeg: [0, 0, 0], targetLengthM: 0 });
  }, [loadGuideFromObject, proceduralRoot]);

  const updateGhostOpacity = useCallback((op: number) => {
    setGhostOpacity(op);
    guideRef.current?.setGhostOpacity(op);
  }, []);

  const setStepIdx = useCallback(
    (idx: number) => {
      if (currentRef.current.stepIdx === idx) return;
      currentRef.current = { ...currentRef.current, stepIdx: idx };
      syncView();
    },
    [syncView]
  );

  const addSurfaceDot = useCallback(
    (pt: [number, number, number], normal: [number, number, number]) => {
      const prev = currentRef.current;
      const { state: s1, vertexId } = findOrAddTraceVertex(prev.traceState, pt, normal);
      if (s1.draftVertexIds[s1.draftVertexIds.length - 1] === vertexId) return;
      commit({
        traceState: { ...s1, draftVertexIds: [...s1.draftVertexIds, vertexId] },
        stepIdx: prev.stepIdx,
      });
    },
    [commit]
  );

  const sealCurrentPanel = useCallback(() => {
    const prev = currentRef.current;
    const spec = RING_SEQUENCE[prev.stepIdx % RING_SEQUENCE.length];
    const minDots = spec.bridgeCenter ? 2 : 3;
    if (prev.traceState.draftVertexIds.length < minDots) return;
    const sealed = sealDraftPanel(prev.traceState, {
      name: spec.name,
      role: spec.role,
      colorHex: spec.colorHex,
      thicknessM: wallThicknessCm / 100,
      mirrorX: spec.mirrorX,
      bridgeCenter: spec.bridgeCenter,
      hinged: spec.hinged,
    });
    commit({ traceState: sealed, stepIdx: prev.stepIdx + 1 });
  }, [commit, wallThicknessCm]);

  const cycleEdge = useCallback(() => {
    const prev = currentRef.current;
    if (prev.traceState.openEdges.length === 0) return;
    commit({
      traceState: cycleSharedRingEdge(prev.traceState),
      stepIdx: prev.stepIdx,
    });
  }, [commit]);

  const popDraftDot = useCallback(() => {
    const prev = currentRef.current;
    if (prev.traceState.draftVertexIds.length === 0) return;
    commit({
      traceState: {
        ...prev.traceState,
        draftVertexIds: prev.traceState.draftVertexIds.slice(0, -1),
      },
      stepIdx: prev.stepIdx,
    });
  }, [commit]);

  const clearDraft = useCallback(() => {
    const prev = currentRef.current;
    if (prev.traceState.draftVertexIds.length === 0) return;
    commit({
      traceState: { ...prev.traceState, draftVertexIds: [] },
      stepIdx: prev.stepIdx,
    });
  }, [commit]);

  const resetAll = useCallback(() => {
    const prev = currentRef.current;
    if (prev.traceState.panels.length === 0 && prev.traceState.draftVertexIds.length === 0 && prev.stepIdx === 0) {
      return;
    }
    commit({ traceState: createEmptyTraceState(), stepIdx: 0 });
  }, [commit]);

  const undo = useCallback((): boolean => {
    const prev = undoStackRef.current.pop();
    if (!prev) return false;
    redoStackRef.current.push(currentRef.current);
    currentRef.current = prev;
    syncView();
    return true;
  }, [syncView]);

  const redo = useCallback((): boolean => {
    const next = redoStackRef.current.pop();
    if (!next) return false;
    undoStackRef.current.push(currentRef.current);
    currentRef.current = next;
    syncView();
    return true;
  }, [syncView]);

  void guideVersion;
  return {
    guide: guideRef.current,
    traceState: historyView.current.traceState,
    stepIdx: historyView.current.stepIdx,
    wallThicknessCm,
    ghostOpacity,
    canUndo: historyView.canUndo,
    canRedo: historyView.canRedo,
    setStepIdx,
    setWallThicknessCm,
    updateGhostOpacity,
    loadGuideFromObject,
    useProceduralAsGuide,
    addSurfaceDot,
    sealCurrentPanel,
    cycleEdge,
    popDraftDot,
    clearDraft,
    resetAll,
    undo,
    redo,
  };
}
