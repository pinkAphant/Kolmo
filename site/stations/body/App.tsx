import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useShallow } from 'zustand/react/shallow';
import { Download, FolderOpen, PanelRight, Play, Save, Shirt, Sliders, Upload } from 'lucide-react';
import { BodyWorkspaceMode, BuiltBodyRig } from './types/bodySchema';
import { DEFAULT_KOLMO_BODY_RECIPE } from './engine/people/kolmoBodyCompiler';
import { useBodyStore, type UploadedBodyAsset } from './store/useBodyStore';
import { importBodyAsset } from './engine/bodyImporter';
import { addBvhMotion, type BodyMotionSource } from './engine/bvhImporter';
import { mountWearableOnRig, parseWardrobeManifest, parseWearableGlb } from './engine/wearableImporter';
import { exportBodyRagdollGlb, exportBodyVrmGlb, triggerBinaryDownload } from './engine/bodyExporter';
import {
  KOLMO_CHARACTER_PRESETS,
  loadKolmoCharacterBuffer,
  type KolmoCharacterPreset,
} from './engine/sampleAssets';
import {
  buildBodyProjectDocument,
  parseBodyProject,
  serializeBodyProject,
  stageAndApplyBodyProject,
  type BodyProjectDocumentV2,
} from './engine/bodyProject';
import { BodyLabDock } from './components/BodyLabDock';
import { AssetGateModal } from './components/AssetGateModal';
import {
  gateBodyImportTransform,
  loadGateAsset,
  transformAndExportGateAsset,
  type AssetGateTransform,
  type GateAsset,
} from './engine/assetGate';
import { disposeObjectTree } from './engine/materials';

const BodyWorkbenchScene = lazy(() =>
  import('./components/BodyWorkbenchScene').then((m) => ({ default: m.BodyWorkbenchScene }))
);
const ArenaGymnasiumScene = lazy(() =>
  import('./components/ArenaGymnasiumScene').then((m) => ({ default: m.ArenaGymnasiumScene }))
);

const WORKSPACE_TABS: Array<{ id: BodyWorkspaceMode; label: string; icon: React.ReactNode }> = [
  { id: 'rig', label: 'Studio', icon: <Sliders className="w-3.5 h-3.5 shrink-0" /> },
  { id: 'arena', label: 'Arena', icon: <Play className="w-3.5 h-3.5 shrink-0" /> },
];

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wearableInputRef = useRef<HTMLInputElement | null>(null);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [exporting, setExporting] = useState<'ragdoll' | 'vrm' | null>(null);
  const mountedSource = useRef<UploadedBodyAsset | null>(null);
  const skipMotionRebuild = useRef<UploadedBodyAsset | null>(null);
  const [activeRig, setActiveRig] = useState<BuiltBodyRig | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [gateQueue, setGateQueue] = useState<GateAsset[]>([]);
  const [gateBusy, setGateBusy] = useState(false);
  const [gateError, setGateError] = useState<string>();

  const {
    workspace,
    inspectorOpen,
    anthropometrics,
    wireframe,
    uploadedBody,
    uploadedWeapon,
    equippedGarments,
    wearableAttachments,
    bodyMorphRevision,
    previewClip,
    weaponProp,
    statusToast,
  } = useBodyStore(
    useShallow((s) => ({
      workspace: s.workspace,
      inspectorOpen: s.inspectorOpen,
      anthropometrics: s.anthropometrics,
      wireframe: s.wireframe,
      uploadedBody: s.uploadedBody,
      uploadedWeapon: s.uploadedWeapon,
      equippedGarments: s.equippedGarments,
      wearableAttachments: s.wearableAttachments,
      bodyMorphRevision: s.bodyMorphRevision,
      previewClip: s.previewClip,
      weaponProp: s.weaponProp,
      statusToast: s.statusToast,
    }))
  );

  const {
    setWorkspace,
    setInspectorOpen,
    setUploadedBody,
    setUploadedWeapon,
    setPreviewClip,
    addWearableAttachment,
    addSceneAsset,
    updateWearableTag,
    setLastExportReport,
    setStatusToast,
  } = useBodyStore.getState();

  const scaleMultiplier = anthropometrics.scaleMultiplier ?? 1.0;
  const totalMassKg = anthropometrics.totalMassKg;
  const use2DofGimbals = anthropometrics.use2DofGimbals;

  // Mount only an explicitly imported body; an empty workbench never resurrects the deleted sample.
  useEffect(() => {
    let cancelled = false;
    const spec = {
      ...useBodyStore.getState().anthropometrics,
      scaleMultiplier,
      totalMassKg,
      use2DofGimbals,
    };

    if (!uploadedBody) {
      mountedSource.current = null;
      setActiveRig((prev) => {
        prev?.dispose();
        return null;
      });
      return;
    }

    if (skipMotionRebuild.current === uploadedBody) {
      skipMotionRebuild.current = null;
      return;
    }

    importBodyAsset(uploadedBody.name, uploadedBody.buffer, spec, uploadedBody.transform)
      .then((rig) => {
        if (cancelled) {
          rig.dispose();
          return;
        }
        try {
          for (const motion of uploadedBody.motions ?? []) addBvhMotion(rig, motion);
        } catch (error) {
          rig.dispose();
          throw error;
        }
        mountedSource.current = uploadedBody;
        setActiveRig((prev) => {
          prev?.dispose();
          return rig;
        });
        if (uploadedBody) {
          setStatusToast({
            tone: 'ok',
            message: `Imported ${uploadedBody.name} (${rig.anthropometrics.heightM.toFixed(2)}m, [1,1,1] baked).`,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusToast({
            tone: 'error',
            message: `GLB import failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [uploadedBody, scaleMultiplier, totalMassKg, use2DofGimbals, setStatusToast]);

  const applyProjectDocument = async (doc: BodyProjectDocumentV2, notify = true) => {
    await stageAndApplyBodyProject(doc, useBodyStore);
    if (notify) {
      useBodyStore.getState().setStatusToast({ tone: 'ok', message: 'Loaded .kolmo-body.json project.' });
    }
  };

  // Boot directly onto the clean homologous 53-bone base human (0 hardcoded starter clothes, 0 IndexedDB resurrection).
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        if (useBodyStore.getState().uploadedBody) return;
        const defaultPreset = KOLMO_CHARACTER_PRESETS[0];
        const bodyBuf = await loadKolmoCharacterBuffer(defaultPreset);
        if (controller.signal.aborted || useBodyStore.getState().uploadedBody) return;
        useBodyStore.getState().patchAnthropometrics({ heightM: defaultPreset.heightM, scaleMultiplier: 1.0 });
        useBodyStore.getState().patchKolmoBodyRecipe({
          ...DEFAULT_KOLMO_BODY_RECIPE,
          heightM: defaultPreset.heightM,
          frameBlend: defaultPreset.id === 'kolmo-female' ? 1.0 : 0.0,
          chestLeft: defaultPreset.id === 'kolmo-female' ? 1.0 : 0.0,
          chestRight: defaultPreset.id === 'kolmo-female' ? 1.0 : 0.0,
          linkChestLR: true,
        });
        useBodyStore.getState().setUploadedBody({
          name: defaultPreset.fileName,
          ext: 'glb',
          buffer: bodyBuf,
          uploadedAt: Date.now(),
          presetId: defaultPreset.id,
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          setStatusToast({
            tone: 'error',
            message: `Base character load failed: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    })();
    return () => controller.abort();
  }, [setStatusToast]);

  useEffect(() => {
    return () => {
      setActiveRig((prev) => {
        prev?.dispose();
        return null;
      });
    };
  }, []);

  useEffect(() => {
    activeRig?.setWireframe?.(wireframe);
  }, [activeRig, wireframe]);

  // Mount sculpted pattern layers (if any) with clean standard PBR materials (zero RGB555 dither)
  useEffect(() => {
    if (!activeRig) return;
    const wardrobeGrp = new THREE.Group();
    wardrobeGrp.name = 'EquippedWardrobe';
    const disposables: Array<{ dispose: () => void }> = [];

    for (const g of equippedGarments) {
      const clonedGeo = g.geometry.clone();
      const mat = new THREE.MeshStandardMaterial({
        name: `Mat_Wardrobe_${g.name}`,
        color: g.colorHex,
        roughness: g.fabric === 'spandex' ? 0.38 : g.fabric === 'armor' ? 0.32 : 0.8,
        metalness: g.fabric === 'armor' ? 0.58 : 0.04,
        wireframe,
        side: THREE.DoubleSide,
      });
      disposables.push(mat, clonedGeo);

      if (clonedGeo.getAttribute('skinIndex') && clonedGeo.getAttribute('skinWeight')) {
        const sm = new THREE.SkinnedMesh(clonedGeo, mat);
        sm.name = `Wardrobe_L${g.layerIndex}_${g.fabric}`;
        sm.castShadow = true;
        sm.receiveShadow = true;
        sm.frustumCulled = false;
        activeRig.root.updateMatrixWorld(true);
        sm.bind(activeRig.skeleton, activeRig.root.matrixWorld);
        wardrobeGrp.add(sm);
      } else {
        const mesh = new THREE.Mesh(clonedGeo, mat);
        mesh.name = `Wardrobe_Static_L${g.layerIndex}`;
        mesh.castShadow = true;
        wardrobeGrp.add(mesh);
      }
    }

    if (wardrobeGrp.children.length > 0) activeRig.root.add(wardrobeGrp);
    return () => {
      if (wardrobeGrp.parent) wardrobeGrp.parent.remove(wardrobeGrp);
      for (const d of disposables) d.dispose();
    };
  }, [activeRig, equippedGarments, wireframe]);

  // Mount external .glb wearables preserving original PBR textures (auto-refits on bodyMorphRevision)
  useEffect(() => {
    if (!activeRig) return;
    void bodyMorphRevision;
    const mounted = wearableAttachments.map((asset) =>
      mountWearableOnRig(asset, activeRig, wireframe)
    );
    return () => {
      for (const m of mounted) m.dispose();
    };
  }, [activeRig, wearableAttachments, wireframe, bodyMorphRevision]);

  const handleWearableUpload = async (files: FileList | File[]) => {
    let added = 0;
    for (const file of Array.from(files)) {
      const lower = file.name.toLowerCase();
      try {
        if (lower.endsWith('.json')) {
          const txt = await file.text();
          const manifest = parseWardrobeManifest(txt);
          const current = useBodyStore.getState().wearableAttachments;
          let matched = 0;
          for (const entry of manifest.entries) {
            const existing = current.find((w) => w.fileName === entry.file || w.name === entry.name);
            if (existing) {
              updateWearableTag(existing.id, entry.tag);
              matched++;
            }
          }
          setStatusToast({
            tone: 'ok',
            message: `Applied wardrobe.manifest.json (${matched}/${manifest.entries.length} entries matched).`,
          });
          continue;
        }

        const buf = await file.arrayBuffer();
        const parsed = await parseWearableGlb(file.name, buf);
        addWearableAttachment(parsed);
        added++;
      } catch (err) {
        setStatusToast({
          tone: 'error',
          message: `Wearable import failed (${file.name}): ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    if (added > 0) {
      setStatusToast({
        tone: 'ok',
        message: `Attached ${added} wearable .GLB${added > 1 ? 's' : ''} (original PBR preserved).`,
      });
    }
  };

  const handleDroppedFiles = async (fileList: FileList) => {
    const files = Array.from(fileList);
    const hasModelFiles = files.some((file) => /\.(glb|gltf|vrm)$/i.test(file.name));
    const loaded: GateAsset[] = [];
    const motions: BodyMotionSource[] = [];
    for (const file of files) {
      try {
        if (/\.bvh$/i.test(file.name)) {
          motions.push({ fileName: file.name, text: await file.text() });
        } else if (/\.(glb|gltf|vrm)$/i.test(file.name)) {
          loaded.push(await loadGateAsset(file.name, await file.arrayBuffer()));
        }
      } catch (error) {
        setStatusToast({ tone: 'error', message: `${file.name}: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
    const manifests = files.filter((file) => file.name.toLowerCase().endsWith('.json'));
    if (manifests.length > 0) await handleWearableUpload(manifests);

    if (motions.length > 0 && loaded.length === 1) {
      loaded[0] = { ...loaded[0], motions };
    } else if (motions.length > 0 && hasModelFiles) {
      setStatusToast({ tone: 'error', message: 'Drop one readable character with its BVH files, or load the character first.' });
    } else if (motions.length > 0) {
      for (const motion of motions) {
        try {
          const source = useBodyStore.getState().uploadedBody;
          if (!activeRig || !source || mountedSource.current !== source) {
            throw new Error('Load a character before importing BVH motion.');
          }
          const { clip, mappedBoneCount, sourceBoneCount } = addBvhMotion(activeRig, motion);
          const next = { ...source, motions: [...(source.motions ?? []).filter((item) => item.fileName !== motion.fileName), motion] };
          mountedSource.current = next;
          skipMotionRebuild.current = next;
          setUploadedBody(next);
          setPreviewClip(clip.name);
          setWorkspace('ik');
          setStatusToast({ tone: 'ok', message: `Playing ${clip.name} · ${mappedBoneCount}/${sourceBoneCount} BVH bones retargeted.` });
        } catch (error) {
          setStatusToast({ tone: 'error', message: `BVH import failed (${motion.fileName}): ${error instanceof Error ? error.message : String(error)}` });
        }
      }
    }
    if (loaded.length > 0) setGateQueue((current) => [...current, ...loaded]);
  };

  const cancelGateAsset = () => {
    if (gateBusy) return;
    setGateError(undefined);
    const current = gateQueue[0];
    if (current) disposeObjectTree(current.scene);
    setGateQueue((queue) => queue.slice(1));
  };

  const confirmGateAsset = async (config: AssetGateTransform) => {
    const current = gateQueue[0];
    if (!current || gateBusy) return;
    setGateBusy(true);
    setGateError(undefined);
    try {
      if (current.motions?.length && config.kind !== 'character') {
        throw new Error('Import this asset as a character to bind its BVH files.');
      }
      const sourceVrm = config.kind === 'character' ? current.vrmBuffer : undefined;
      const transform = sourceVrm ? gateBodyImportTransform(current, config) : undefined;
      const buffer = sourceVrm ?? await transformAndExportGateAsset(current, config);
      if (config.kind === 'character') {
        const currentAnthropometrics = useBodyStore.getState().anthropometrics;
        const spec = { ...currentAnthropometrics, scaleMultiplier: 1 };
        const probe = await importBodyAsset(current.fileName, buffer, spec, transform);
        let motionClip: string | undefined;
        try {
          for (const motion of current.motions ?? []) motionClip = addBvhMotion(probe, motion).clip.name;
        } finally {
          probe.dispose();
        }
        useBodyStore.getState().patchAnthropometrics({ scaleMultiplier: 1 });
        setUploadedBody({
          name: current.fileName,
          ext: current.fileName.toLowerCase().endsWith('.vrm') ? 'vrm' : 'glb',
          buffer,
          uploadedAt: Date.now(),
          transform,
          motions: current.motions,
        });
        if (motionClip) {
          setPreviewClip(motionClip);
          setWorkspace('rig');
        }
      } else if (config.kind === 'clothing') {
        addWearableAttachment(await parseWearableGlb(current.fileName, buffer));
        setWorkspace('rig');
      } else if (config.kind === 'handheld') {
        setUploadedWeapon({ name: current.fileName, buffer, uploadedAt: Date.now() });
        setWorkspace('rig');
      } else {
        const mounted = await loadGateAsset(current.fileName, buffer);
        addSceneAsset(mounted.scene);
      }
      disposeObjectTree(current.scene);
      setGateQueue((queue) => queue.slice(1));
      setStatusToast({ tone: 'ok', message: `${current.fileName} mounted as ${config.kind}.` });
    } catch (error) {
      setGateError(error instanceof Error ? error.message : String(error));
    } finally {
      setGateBusy(false);
    }
  };

  const slugOf = (rig: BuiltBodyRig) => rig.label.replace(/\.(glb|vrm)$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_');

  const handleLoadKolmoPreset = async (preset: KolmoCharacterPreset) => {
    try {
      const buffer = await loadKolmoCharacterBuffer(preset);
      useBodyStore.getState().patchAnthropometrics({
        heightM: preset.heightM,
        scaleMultiplier: 1.0,
      });
      useBodyStore.getState().patchKolmoBodyRecipe({
        ...DEFAULT_KOLMO_BODY_RECIPE,
        heightM: preset.heightM,
        frameBlend: preset.id === 'kolmo-female' ? 1.0 : 0.0,
        chestLeft: preset.id === 'kolmo-female' ? 1.0 : 0.0,
        chestRight: preset.id === 'kolmo-female' ? 1.0 : 0.0,
        linkChestLR: true,
      });
      setUploadedBody({
        name: preset.fileName,
        ext: 'glb',
        buffer,
        uploadedAt: Date.now(),
        presetId: preset.id,
      });
    } catch (error) {
      setStatusToast({
        tone: 'error',
        message: `Failed to load ${preset.label}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  const handleExportRagdoll = async () => {
    if (!activeRig) return;
    setExporting('ragdoll');
    try {
      const { buffer, validation } = await exportBodyRagdollGlb(activeRig, wearableAttachments);
      setLastExportReport(validation);
      if (!validation.valid) {
        setStatusToast({ tone: 'error', message: `Ragdoll GLB validation failed: ${validation.errors[0]}` });
        return;
      }
      triggerBinaryDownload(buffer, `${slugOf(activeRig)}_khr_ragdoll.glb`);
      setStatusToast({
        tone: 'ok',
        message: `Exported KHR Ragdoll GLB (${validation.bodyCount} bodies, ${validation.jointCount} joints).`,
      });
    } catch (error) {
      setStatusToast({
        tone: 'error',
        message: `Ragdoll export failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setExporting(null);
    }
  };

  const handleSaveProject = () => {
    const doc = buildBodyProjectDocument({
      workspace,
      anthropometrics,
      clip: previewClip,
      wireframe,
      uploadedBody,
      uploadedWeapon,
      equippedGarments,
      wearableAttachments,
      equippedArmoryId: weaponProp,
      includeBinaryPayloads: true,
    });
    const json = serializeBodyProject(doc);
    const buf = new TextEncoder().encode(json).buffer;
    triggerBinaryDownload(buf, 'character.kolmo-body.json', 'application/json');
    setStatusToast({ tone: 'ok', message: 'Saved character.kolmo-body.json.' });
  };

  const handleLoadProjectFile = async (file: File) => {
    try {
      const doc = parseBodyProject(await file.text());
      await applyProjectDocument(doc, true);
    } catch (error) {
      setStatusToast({
        tone: 'error',
        message: `Project load failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  const handleExportVrm = async () => {
    if (!activeRig) return;
    setExporting('vrm');
    try {
      const { buffer, validation } = await exportBodyVrmGlb(activeRig);
      setLastExportReport(validation);
      if (!validation.valid) {
        setStatusToast({ tone: 'error', message: `VRM 1.0 validation failed: ${validation.errors[0]}` });
        return;
      }
      triggerBinaryDownload(buffer, `${slugOf(activeRig)}_vrm1.vrm`);
      setStatusToast({
        tone: 'ok',
        message: `Exported VRM 1.0 Actor (${validation.clipCount} clips, ${wearableAttachments.length} wearables).`,
      });
    } catch (error) {
      setStatusToast({
        tone: 'error',
        message: `VRM export failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setExporting(null);
    }
  };

  return (
    <div
      className="w-full h-dvh flex flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)] overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void handleDroppedFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Single-line Compact Top Navigation Bar */}
      <header className="h-10 shrink-0 border-b border-[var(--border-hairline)] bg-[var(--surface-dock)] px-2.5 flex items-center justify-between gap-2 flex-nowrap overflow-hidden">
        <div className="flex items-center gap-1.5 min-w-0">
          <div
            role="tablist"
            aria-label="Character modes"
            className="flex items-center gap-0.5 flex-nowrap overflow-x-auto no-scrollbar min-w-0"
          >
            {WORKSPACE_TABS.map((t) => {
              const selected = workspace === t.id;
              return (
                <button
                  key={t.id}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  onClick={() => setWorkspace(t.id)}
                  className="workspace-tab flex-none flex items-center gap-1 px-2 py-1 rounded-t text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-control)] focus-visible:outline-1 focus-visible:outline-[var(--accent-signal)]"
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept=".vrm,.glb,.gltf,.bvh"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) void handleDroppedFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={wearableInputRef}
            type="file"
            accept=".glb,.gltf,.json"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) void handleDroppedFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={projectInputRef}
            type="file"
            accept=".json,.kolmo-body.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLoadProjectFile(f);
              e.target.value = '';
            }}
          />
          <input
            ref={(el) => {
              folderInputRef.current = el;
              el?.setAttribute('webkitdirectory', '');
            }}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) void handleDroppedFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--ink-muted)] cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3 h-3 shrink-0" />
            <span>Import Files</span>
          </button>

          <button
            type="button"
            onClick={() => wearableInputRef.current?.click()}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[var(--surface-control)] border border-[var(--accent-gizmo)] text-[var(--accent-gizmo)] hover:opacity-90 cursor-pointer whitespace-nowrap"
          >
            <Shirt className="w-3 h-3 shrink-0" />
            <span>+ Wearable</span>
          </button>

          <button
            type="button"
            onClick={handleSaveProject}
            title="Save .kolmo-body.json project"
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--ink-muted)] cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3 h-3 shrink-0" />
            <span>Save</span>
          </button>

          <button
            type="button"
            onClick={() => projectInputRef.current?.click()}
            title="Load .kolmo-body.json project"
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--ink-muted)] cursor-pointer whitespace-nowrap"
          >
            <FolderOpen className="w-3 h-3 shrink-0" />
            <span>Load</span>
          </button>

          <button
            type="button"
            disabled={!activeRig || exporting !== null}
            onClick={() => void handleExportRagdoll()}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold bg-[var(--surface-control)] border border-[var(--accent-valid)] text-[var(--accent-valid)] hover:bg-[var(--accent-valid)] hover:text-[var(--surface-canvas)] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3 h-3 shrink-0" />
            <span>{exporting === 'ragdoll' ? '…' : 'Ragdoll'}</span>
          </button>

          <button
            type="button"
            disabled={!activeRig || exporting !== null}
            onClick={() => void handleExportVrm()}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold bg-[var(--accent-signal)] text-[var(--surface-canvas)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3 h-3 shrink-0" />
            <span>{exporting === 'vrm' ? '…' : 'VRM'}</span>
          </button>

          <button
            type="button"
            aria-label={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
            aria-expanded={inspectorOpen}
            onClick={() => setInspectorOpen(!inspectorOpen)}
            title={inspectorOpen ? 'Hide side inspector' : 'Show side inspector'}
            className={`p-1.5 rounded border cursor-pointer transition-colors ${
              inspectorOpen
                ? 'bg-[var(--surface-control)] border-[var(--accent-signal)] text-[var(--accent-signal)]'
                : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Full-Height 3D Viewport + Collapsible Side Inspector */}
      <div className="flex-1 min-h-0 min-w-0 flex relative">
        <main className="flex-1 min-h-0 min-w-0 relative">
          {!activeRig ? (
            <div className="w-full h-full flex items-center justify-center p-6">
              <div className="flex max-w-sm flex-col items-center gap-3 text-center font-mono">
                <Upload className="h-7 w-7 text-[var(--accent-signal)]" />
                <div className="text-sm font-semibold text-[var(--ink-primary)]">Import a T-pose character</div>
                <p className="text-xs leading-5 text-[var(--ink-muted)]">
                  Choose a .VRM, .GLB, or .GLTF file.
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-1 flex items-center gap-2 rounded border border-[var(--accent-signal)] bg-[var(--accent-signal)] px-3 py-2 text-xs font-semibold text-[var(--surface-canvas)] cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Choose T-pose file
                </button>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {KOLMO_CHARACTER_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => void handleLoadKolmoPreset(preset)}
                      className="rounded border border-[var(--border-hairline)] bg-[var(--surface-control)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-signal)] cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="w-full h-full flex items-center justify-center text-xs font-mono text-[var(--ink-muted)]">
                  Loading 3D viewport…
                </div>
              }
            >
              {workspace === 'arena' ? (
                <ArenaGymnasiumScene rig={activeRig} />
              ) : (
                <BodyWorkbenchScene rig={activeRig} />
              )}
            </Suspense>
          )}

          {dragActive && (
            <div className="pointer-events-none absolute inset-3 z-30 rounded-lg border-2 border-dashed border-[var(--accent-signal)] bg-[var(--surface-canvas)]/75 flex items-center justify-center font-mono text-xs text-[var(--accent-signal)]">
              Drop .GLB / .VRM bodies, .BVH motion, wearables, or wardrobe.manifest.json
            </div>
          )}

          {statusToast && (
            <div
              onClick={() => setStatusToast(null)}
              className={`absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded border text-xs font-mono cursor-pointer max-w-[90%] truncate ${
                statusToast.tone === 'error'
                  ? 'bg-rose-950/95 border-rose-500/60 text-rose-200'
                  : statusToast.tone === 'ok'
                    ? 'bg-[var(--surface-dock)] border-[var(--accent-valid)] text-[var(--accent-valid)]'
                    : 'bg-[var(--surface-dock)] border-[var(--border-hairline)] text-[var(--ink-primary)]'
              }`}
            >
              {statusToast.message}
            </div>
          )}
        </main>

        <BodyLabDock
          activeRig={activeRig}
          onOpenBodyPicker={() => fileInputRef.current?.click()}
          onOpenWearablePicker={() => wearableInputRef.current?.click()}
        />
      </div>

      {gateQueue[0] && (
        <AssetGateModal
          asset={gateQueue[0]}
          queueLength={gateQueue.length}
          busy={gateBusy}
          error={gateError}
          onCancel={cancelGateAsset}
          onConfirm={(config) => void confirmGateAsset(config)}
        />
      )}
    </div>
  );
}
