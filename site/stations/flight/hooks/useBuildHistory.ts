import { useCallback, useRef, useState } from 'react';
import {
  ARCHETYPE_SPECS,
  type FlightEnvironmentMode,
  type PartOffsetMap,
  type VehicleLoadout,
} from '../engine/vehicleSpecs';

export interface BuildSnapshot {
  loadout: VehicleLoadout;
  offsets: PartOffsetMap;
  selectedPartName: string | null;
}

const MAX_HISTORY = 60;
const COALESCE_WINDOW_MS = 450;

const CONTINUOUS_KEYS = new Set<string>([
  'wingspanScale',
  'fuselageScale',
  'rideHeightM',
  'thrusterScale',
  'boostMultiplier',
  'rotorBladeCount',
  'suspensionTravelM',
]);

function cloneOffsets(offsets: PartOffsetMap): PartOffsetMap {
  const out: PartOffsetMap = {};
  for (const [k, v] of Object.entries(offsets)) {
    out[k] = [v[0], v[1], v[2]];
  }
  return out;
}

function cloneSnapshot(snap: BuildSnapshot): BuildSnapshot {
  return {
    loadout: {
      ...snap.loadout,
      wheelPuck: { ...snap.loadout.wheelPuck },
    },
    offsets: cloneOffsets(snap.offsets),
    selectedPartName: snap.selectedPartName,
  };
}

function inferCoalesceKey(patch: Partial<VehicleLoadout>): string | null {
  const keys = Object.keys(patch);
  if (keys.length !== 1) return null;
  const k = keys[0];
  if (CONTINUOUS_KEYS.has(k)) return k;
  if (k === 'wheelPuck' && patch.wheelPuck) {
    // Coalesce continuous wheel radius / sides slider drags, but not discrete preset changes
    return patch.wheelPuck.preset ? null : 'wheelPuck';
  }
  return null;
}

function isSameOffset(a: [number, number, number] | undefined, b: [number, number, number]): boolean {
  if (!a) return Math.abs(b[0]) < 1e-5 && Math.abs(b[1]) < 1e-5 && Math.abs(b[2]) < 1e-5;
  return Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5 && Math.abs(a[2] - b[2]) < 1e-5;
}

export function useBuildHistory(
  initialLoadout: VehicleLoadout,
  onArchetypeSwitch?: (nextEnv: FlightEnvironmentMode) => void
) {
  const initialSnap: BuildSnapshot = {
    loadout: { ...initialLoadout, wheelPuck: { ...initialLoadout.wheelPuck } },
    offsets: {},
    selectedPartName: null,
  };

  const currentRef = useRef<BuildSnapshot>(initialSnap);
  const undoStackRef = useRef<BuildSnapshot[]>([]);
  const redoStackRef = useRef<BuildSnapshot[]>([]);
  const lastCoalesceRef = useRef<{ key: string | null; time: number }>({ key: null, time: 0 });
  const onArchetypeSwitchRef = useRef(onArchetypeSwitch);
  onArchetypeSwitchRef.current = onArchetypeSwitch;

  const [state, setState] = useState<{
    current: BuildSnapshot;
    canUndo: boolean;
    canRedo: boolean;
  }>({
    current: initialSnap,
    canUndo: false,
    canRedo: false,
  });

  const syncView = useCallback(() => {
    setState({
      current: currentRef.current,
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
    });
  }, []);

  const pushUndoSnapshot = useCallback((coalesceKey: string | null) => {
    const now = Date.now();
    const shouldCoalesce =
      coalesceKey !== null &&
      lastCoalesceRef.current.key === coalesceKey &&
      now - lastCoalesceRef.current.time <= COALESCE_WINDOW_MS &&
      undoStackRef.current.length > 0;

    if (!shouldCoalesce) {
      undoStackRef.current.push(cloneSnapshot(currentRef.current));
      if (undoStackRef.current.length > MAX_HISTORY) {
        undoStackRef.current.shift();
      }
    }
    redoStackRef.current.length = 0;
    lastCoalesceRef.current = { key: coalesceKey, time: now };
  }, []);

  const updateLoadout = useCallback(
    (patch: Partial<VehicleLoadout>) => {
      const prev = currentRef.current;
      const nextLoadout: VehicleLoadout = {
        ...prev.loadout,
        ...patch,
        wheelPuck: patch.wheelPuck ? { ...prev.loadout.wheelPuck, ...patch.wheelPuck } : { ...prev.loadout.wheelPuck },
      };

      const coalesceKey = inferCoalesceKey(patch);
      pushUndoSnapshot(coalesceKey);

      const archetypeChanged = Boolean(patch.archetype && patch.archetype !== prev.loadout.archetype);
      currentRef.current = {
        loadout: nextLoadout,
        offsets: archetypeChanged ? {} : prev.offsets,
        selectedPartName: archetypeChanged ? null : prev.selectedPartName,
      };

      if (archetypeChanged && patch.archetype) {
        onArchetypeSwitchRef.current?.(ARCHETYPE_SPECS[patch.archetype].defaultEnv);
      }
      syncView();
    },
    [pushUndoSnapshot, syncView]
  );

  const commitPartOffset = useCallback(
    (partName: string, offset: [number, number, number]) => {
      const prev = currentRef.current;
      if (isSameOffset(prev.offsets[partName], offset)) return;
      pushUndoSnapshot(null);
      currentRef.current = {
        ...prev,
        offsets: {
          ...cloneOffsets(prev.offsets),
          [partName]: [offset[0], offset[1], offset[2]],
        },
      };
      syncView();
    },
    [pushUndoSnapshot, syncView]
  );

  const resetOffsets = useCallback(() => {
    const prev = currentRef.current;
    if (Object.keys(prev.offsets).length === 0) {
      if (prev.selectedPartName !== null) {
        currentRef.current = { ...prev, selectedPartName: null };
        syncView();
      }
      return;
    }
    pushUndoSnapshot(null);
    currentRef.current = {
      ...prev,
      offsets: {},
      selectedPartName: null,
    };
    syncView();
  }, [pushUndoSnapshot, syncView]);

  const setSelectedPartName = useCallback(
    (name: string | null) => {
      if (currentRef.current.selectedPartName === name) return;
      currentRef.current = { ...currentRef.current, selectedPartName: name };
      syncView();
    },
    [syncView]
  );

  const undo = useCallback((): boolean => {
    const prevSnap = undoStackRef.current.pop();
    if (!prevSnap) return false;
    const oldArchetype = currentRef.current.loadout.archetype;
    redoStackRef.current.push(cloneSnapshot(currentRef.current));
    currentRef.current = prevSnap;
    lastCoalesceRef.current = { key: null, time: 0 };
    if (prevSnap.loadout.archetype !== oldArchetype) {
      onArchetypeSwitchRef.current?.(ARCHETYPE_SPECS[prevSnap.loadout.archetype].defaultEnv);
    }
    syncView();
    return true;
  }, [syncView]);

  const redo = useCallback((): boolean => {
    const nextSnap = redoStackRef.current.pop();
    if (!nextSnap) return false;
    const oldArchetype = currentRef.current.loadout.archetype;
    undoStackRef.current.push(cloneSnapshot(currentRef.current));
    currentRef.current = nextSnap;
    lastCoalesceRef.current = { key: null, time: 0 };
    if (nextSnap.loadout.archetype !== oldArchetype) {
      onArchetypeSwitchRef.current?.(ARCHETYPE_SPECS[nextSnap.loadout.archetype].defaultEnv);
    }
    syncView();
    return true;
  }, [syncView]);

  return {
    loadout: state.current.loadout,
    offsets: state.current.offsets,
    selectedPartName: state.current.selectedPartName,
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    updateLoadout,
    commitPartOffset,
    resetOffsets,
    setSelectedPartName,
    undo,
    redo,
  };
}
