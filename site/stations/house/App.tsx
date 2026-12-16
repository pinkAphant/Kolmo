import React, { Suspense, lazy, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Copy, Download, FolderOpen, X } from 'lucide-react';
import { disposeKhrBundle } from 'station-khr3';
import { BuildViewport } from './components/BuildViewport';
import { HouseBuildDock } from './components/HouseBuildDock';
import { HouseHeader } from './components/HouseHeader';
import { WalkHudOverlay } from './components/WalkHudOverlay';
import { WalkTouchControls } from './components/WalkTouchControls';
import { exportC12HouseGlb, exportImportedHouseGlb } from './engine/houseExporter';
import { serializeHouseRecipe } from './engine/houseRecipes';
import { parseHouseRecipeJson, recipeToJsonFile } from './engine/recipeFiles';
import { LatestOperationGate } from './engine/asyncOperations';
import { useHouseStore, useShallow } from './engine/houseStore';
import { installHouseWebMcp } from './engine/webMcp';

const LazyWalkthroughScene = lazy(async () => {
  const m = await import('./components/WalkthroughScene');
  return { default: m.WalkthroughScene };
});

function attachLightDismissFallback(dialog: HTMLDialogElement): () => void {
  if ('closedBy' in HTMLDialogElement.prototype) return () => {};
  const outside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  const onDown = (e: PointerEvent) => {
    pressedOutside = outside(e);
  };
  const onUp = (e: PointerEvent) => {
    if (pressedOutside && outside(e)) dialog.close();
  };
  dialog.addEventListener('pointerdown', onDown);
  dialog.addEventListener('pointerup', onUp);
  return () => {
    dialog.removeEventListener('pointerdown', onDown);
    dialog.removeEventListener('pointerup', onUp);
  };
}

function ModalDialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const cleanupFallback = attachLightDismissFallback(dlg);
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
    return cleanupFallback;
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={() => {
        if (ref.current) ref.current.returnValue = '';
        onClose();
      }}
      className="m-auto w-[min(620px,94vw)] max-h-[82dvh] rounded-xl border border-white/[0.12] bg-zinc-950 text-zinc-100 p-0 overflow-hidden shadow-2xl"
    >
      <div className="flex flex-col max-h-[82dvh]">
        <div className="h-10 px-3.5 border-b border-white/[0.08] flex items-center justify-between shrink-0">
          <h1 id={titleId} className="text-xs font-medium text-zinc-100 m-0">
            {title}
          </h1>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close dialog"
            className="p-1.5 text-zinc-400 hover:text-zinc-100 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function App() {
  const [dragOver, setDragOver] = useState(false);
  const [actuateNonce, setActuateNonce] = useState(0);
  const [recipeDraft, setRecipeDraft] = useState('');
  const [manifestError, setManifestError] = useState<string | null>(null);
  const recipeFileInputRef = useRef<HTMLInputElement | null>(null);
  const exportGateRef = useRef(new LatestOperationGate());
  const manifestGateRef = useRef(new LatestOperationGate());

  const {
    workspace,
    recipeName,
    pieces,
    props,
    pieceSkins,
    skinTheme,
    interiorStyle,
    importedScene,
    nodeTags,
    manifestOpen,
    recipeModalOpen,
    lastExport,
    setManifestOpen,
    setRecipeModalOpen,
  } = useHouseStore(
    useShallow((s) => ({
      workspace: s.workspace,
      recipeName: s.recipeName,
      pieces: s.pieces,
      props: s.props,
      pieceSkins: s.pieceSkins,
      skinTheme: s.skinTheme,
      interiorStyle: s.interiorStyle,
      importedScene: s.importedScene,
      nodeTags: s.nodeTags,
      manifestOpen: s.manifestOpen,
      recipeModalOpen: s.recipeModalOpen,
      lastExport: s.lastExport,
      setManifestOpen: s.setManifestOpen,
      setRecipeModalOpen: s.setRecipeModalOpen,
    })),
  );

  useEffect(() => installHouseWebMcp(), []);

  useEffect(() => {
    if (recipeModalOpen) {
      const s = useHouseStore.getState();
      setRecipeDraft(JSON.stringify(serializeHouseRecipe(s.recipeName, s.pieces, s.props), null, 2));
    }
  }, [recipeModalOpen]);

  const saveRecipeDraft = () => {
    const s = useHouseStore.getState();
    try {
      const parsed = parseHouseRecipeJson(recipeDraft);
      const file = recipeToJsonFile(parsed.name, parsed.pieces, parsed.props);
      const url = URL.createObjectURL(new Blob([file.json], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      s.setStatusMessage(`Saved ${file.fileName}`);
    } catch (error) {
      s.setStatusMessage(`Recipe save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const openRecipeFile = async (file: File) => {
    const s = useHouseStore.getState();
    try {
      const text = await file.text();
      s.loadRecipeJsonText(text);
      setRecipeModalOpen(false);
    } catch (error) {
      s.setStatusMessage(`Recipe open failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleExportGlb = useCallback(async () => {
    const s = useHouseStore.getState();
    const gate = exportGateRef.current;
    const token = gate.begin();
    s.setStatusMessage('Packing .glb…');
    try {
      const isImported = s.workspace === 'import' && s.importedScene;
      const res = isImported
        ? await exportImportedHouseGlb(s.importedScene!, s.nodeTags)
        : await exportC12HouseGlb(s.recipeName, s.pieces, s.pieceSkins, {
            skinTheme: s.skinTheme,
            interiorStyle: s.interiorStyle,
            props: s.props,
          });
      try {
        if (!gate.isCurrent(token)) return;
        if (!res.summary.valid) {
          s.setStatusMessage(`Export failed: ${res.summary.reasons.join('; ') || 'Semantic validation failed.'}`);
          return;
        }
        const safeName =
          (isImported ? s.importedFileName?.replace(/\.[^.]+$/, '') : s.recipeName)
            ?.toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '_') || 'c12_house';
        const blob = new Blob([res.buffer], { type: 'model/gltf-binary' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeName}_khr.glb`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);

        s.setLastExport(
          res.summary,
          `Saved ${safeName}_khr.glb · ${(res.summary.byteLength / 1024).toFixed(1)} KB · ${res.summary.jointCount} joints`,
        );
      } finally {
        disposeKhrBundle(res.bundle);
      }
    } catch (err) {
      if (gate.isCurrent(token)) {
        s.setStatusMessage(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }, []);

  useEffect(() => {
    const gate = manifestGateRef.current;
    const token = gate.begin();
    if (!manifestOpen) {
      setManifestError(null);
      return () => gate.invalidate();
    }
    setManifestError(null);
    useHouseStore.getState().setLastExport(null);

    const compile = async () => {
      try {
        const res = workspace === 'import' && importedScene
          ? await exportImportedHouseGlb(importedScene, nodeTags)
          : await exportC12HouseGlb(recipeName, pieces, pieceSkins, { skinTheme, interiorStyle, props });
        try {
          if (!gate.isCurrent(token)) return;
          if (!res.summary.valid) throw new Error(res.summary.reasons.join('; ') || 'Semantic validation failed.');
          useHouseStore.getState().setLastExport(res.summary);
        } finally {
          disposeKhrBundle(res.bundle);
        }
      } catch (error) {
        if (!gate.isCurrent(token)) return;
        const message = error instanceof Error ? error.message : String(error);
        setManifestError(message);
        useHouseStore.getState().setStatusMessage(`Manifest compile failed: ${message}`);
      }
    };
    void compile();
    return () => gate.invalidate();
  }, [manifestOpen, workspace, recipeName, pieces, props, pieceSkins, skinTheme, interiorStyle, importedScene, nodeTags]);

  useEffect(() => () => {
    exportGateRef.current.invalidate();
    manifestGateRef.current.invalidate();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (manifestOpen || recipeModalOpen || e.repeat) return;

      const s = useHouseStore.getState();
      if (e.ctrlKey || e.metaKey) {
        if (e.code === 'KeyZ') {
          e.preventDefault();
          if (e.shiftKey) s.redo();
          else s.undo();
        } else if (e.code === 'KeyY') {
          e.preventDefault();
          s.redo();
        }
        return;
      }

      if (e.code === 'Escape' && s.workspace === 'build') {
        s.setSelectedCatalogFile(null);
        s.selectProp(null);
        s.setDeleteMode(false);
        return;
      }

      if (e.code === 'KeyF' && s.workspace === 'build') {
        s.setBuildMode(s.buildMode === 'furnish' ? 'structure' : 'furnish');
        return;
      }
      if (e.code === 'KeyC' && s.workspace === 'build') {
        s.cycleCutawayMode();
        return;
      }

      if (e.code === 'KeyQ') {
        if (s.workspace === 'build' && s.buildMode === 'furnish') s.rotatePropDraftOrSelected(-1);
        else s.cycleSnapSpin(-1);
      } else if (e.code === 'KeyE' || e.code === 'KeyR') {
        if (s.workspace === 'build' && s.buildMode === 'furnish') s.rotatePropDraftOrSelected(1);
        else s.cycleSnapSpin(1);
      } else if (e.code === 'KeyO') {
        s.toggleDoorsOpen();
      } else if (e.code === 'KeyP' && s.workspace === 'build' && s.buildMode === 'furnish' && s.selectedPropId) {
        s.togglePinProp(s.selectedPropId);
      } else if (e.code === 'KeyD' && s.workspace === 'build' && s.buildMode === 'furnish' && s.selectedPropId) {
        s.duplicateProp(s.selectedPropId);
      } else if (e.code === 'Delete' || e.code === 'Backspace') {
        if (s.workspace === 'build') {
          if (s.buildMode === 'furnish' && s.selectedPropId) {
            s.removePropById(s.selectedPropId);
          } else {
            s.setDeleteMode(!s.deleteMode);
          }
        }
      } else if (e.code === 'KeyX') {
        if (s.workspace === 'build') s.setDeleteMode(!s.deleteMode);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [manifestOpen, recipeModalOpen]);

  return (
    <div
      className="w-full h-dvh flex flex-col overflow-hidden bg-zinc-950"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void useHouseStore.getState().ingestImportFile(file);
      }}
    >
      <HouseHeader onExportGlb={() => void handleExportGlb()} />

      <main className="flex-1 relative min-w-0 min-h-0 flex">
        {workspace === 'walk' ? (
          <Suspense fallback={<div className="flex-1 bg-zinc-950" />}>
            <LazyWalkthroughScene actuateNonce={actuateNonce} />
            <WalkHudOverlay />
            <WalkTouchControls onActuate={() => setActuateNonce((n) => n + 1)} />
          </Suspense>
        ) : (
          <>
            <BuildViewport />
            <HouseBuildDock />
          </>
        )}
      </main>

      {dragOver && (
        <div className="fixed inset-4 z-40 pointer-events-none border border-dashed border-sky-400/50 bg-zinc-950/85 rounded-xl flex items-center justify-center text-xs font-mono text-zinc-200">
          Drop .glb or .gltf to import
        </div>
      )}

      <ModalDialog
        open={recipeModalOpen}
        title="C12 House Recipe JSON"
        onClose={() => setRecipeModalOpen(false)}
      >
        <div className="p-3 flex flex-col gap-2.5 flex-1 min-h-0">
          <textarea
            aria-label="C12 recipe JSON"
            autoFocus
            value={recipeDraft}
            onChange={(e) => setRecipeDraft(e.target.value)}
            className="w-full h-72 p-2.5 rounded-lg bg-zinc-900 border border-white/10 font-mono text-[11px] text-zinc-200 resize-y"
          />
          <input
            ref={recipeFileInputRef}
            type="file"
            accept=".json,.c12.json,application/json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void openRecipeFile(file);
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => recipeFileInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white/[0.08] hover:bg-white/[0.14] text-xs cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Open JSON</span>
              </button>
              <button
                type="button"
                onClick={saveRecipeDraft}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white/[0.08] hover:bg-white/[0.14] text-xs cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Save JSON</span>
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    const s = useHouseStore.getState();
                    try {
                      if (!navigator.clipboard) throw new Error('Clipboard API is unavailable.');
                      await navigator.clipboard.writeText(recipeDraft);
                      s.setStatusMessage('Copied recipe JSON');
                    } catch (error) {
                      s.setStatusMessage(`Copy failed: ${error instanceof Error ? error.message : String(error)}`);
                    }
                  })();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white/[0.08] hover:bg-white/[0.14] text-xs cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    useHouseStore.getState().loadRecipeJsonText(recipeDraft);
                    setRecipeModalOpen(false);
                  } catch (err) {
                    useHouseStore
                      .getState()
                      .setStatusMessage(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
                  }
                }}
                className="px-3 py-1 rounded bg-zinc-100 text-zinc-950 text-xs font-semibold cursor-pointer"
              >
                Apply Recipe
              </button>
            </div>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={manifestOpen}
        title="glTF KHR_physics_rigid_bodies Manifest"
        onClose={() => setManifestOpen(false)}
      >
        <pre className="p-3.5 overflow-auto text-[11px] leading-relaxed font-mono text-zinc-300 flex-1">
          {manifestError ?? lastExport?.manifestJson ?? 'Compiling…'}
        </pre>
      </ModalDialog>
    </div>
  );
}

export default App;
