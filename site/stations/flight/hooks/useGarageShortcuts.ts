import { useEffect, useRef } from 'react';
import type { GarageMode } from '../engine/vehicleSpecs';

interface ShortcutHandlers {
  mode: GarageMode;
  onUndo: () => void;
  onRedo: () => void;
  onToggleDoors: () => void;
  onToggleFlip: () => void;
  onToggleXray: () => void;
  onToggleSteer: () => void;
  onToggleThrottle: () => void;
  onToggleIkDots?: () => void;
  onToggleDock: () => void;
  onFireSlug?: () => void;
  onResetPad?: () => void;
  onToggleTailRotor?: () => void;
  onToggleEnvMode?: () => void;
  onSelectArchetypeIndex?: (idx: number) => void;
  onTraceSeal?: () => void;
  onTraceCycleEdge?: () => void;
  onTracePopDot?: () => void;
  onTogglePaintWire?: () => void;
  onEscape: () => void;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'password', 'number', 'tel']);

function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has((target.type || 'text').toLowerCase());
  }
  return false;
}

function isFormControlTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export function useGarageShortcuts(handlers: ShortcutHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = ref.current;

      // Global Ctrl+Z / Cmd+Z (Undo) and Ctrl+Shift+Z / Cmd+Shift+Z / Ctrl+Y / Cmd+Y (Redo)
      // Works across Build, Trace, and Paint modes — even immediately after adjusting a slider, checkbox, or select.
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (isTextEditingTarget(e.target)) return;
        const lowerKey = e.key.toLowerCase();
        const isUndoKey = lowerKey === 'z' || e.code === 'KeyZ';
        const isRedoYKey = (lowerKey === 'y' || e.code === 'KeyY') && !e.shiftKey;
        if (h.mode !== 'test' && (isUndoKey || isRedoYKey)) {
          e.preventDefault();
          if (isRedoYKey || e.shiftKey) h.onRedo();
          else h.onUndo();
        }
        return;
      }

      // Do not hijack single-key shortcuts while typing or interacting with form controls, or when Alt is held
      if (e.altKey || isFormControlTarget(e.target)) return;

      if (h.mode === 'paint') {
        if (e.code === 'KeyW') h.onTogglePaintWire?.();
        else if (e.code === 'KeyH') h.onToggleDock();
        else if (e.code === 'Escape') h.onEscape();
        return;
      }
      if (h.mode === 'test') {
        if (e.code === 'KeyF') h.onFireSlug?.();
        else if (e.code === 'KeyX') h.onToggleTailRotor?.();
        else if (e.code === 'KeyG') h.onToggleEnvMode?.();
        else if (e.code === 'KeyR') h.onResetPad?.();
        else if (e.code === 'KeyO') h.onToggleDoors();
        else if (e.code === 'KeyH') h.onToggleDock();
        else if (e.code === 'Escape') h.onEscape();
        else if (e.code === 'Space') e.preventDefault();
        return;
      }
      if (h.mode === 'trace') {
        if (e.code === 'Enter') { e.preventDefault(); h.onTraceSeal?.(); }
        else if (e.code === 'Tab') { e.preventDefault(); h.onTraceCycleEdge?.(); }
        else if (e.code === 'Backspace') { e.preventDefault(); h.onTracePopDot?.(); }
        else if (e.code === 'KeyD' || e.code === 'KeyO') h.onToggleDoors();
        else if (e.code === 'KeyH') h.onToggleDock();
        else if (e.code === 'Escape') h.onEscape();
        return;
      }
      if (e.code >= 'Digit1' && e.code <= 'Digit6') {
        h.onSelectArchetypeIndex?.(Number(e.code.slice(-1)) - 1);
      } else if (e.code === 'KeyD' || e.code === 'KeyO') h.onToggleDoors();
      else if (e.code === 'KeyI') h.onToggleIkDots?.();
      else if (e.code === 'KeyU') h.onToggleFlip();
      else if (e.code === 'KeyT') h.onToggleXray();
      else if (e.code === 'KeyS') h.onToggleSteer();
      else if (e.code === 'Space') { e.preventDefault(); h.onToggleThrottle(); }
      else if (e.code === 'KeyH') h.onToggleDock();
      else if (e.code === 'Escape') h.onEscape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
