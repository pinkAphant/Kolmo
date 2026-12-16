import { useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  Download,
  Eye,
  EyeOff,
  FileCode2,
  Grid3X3,
  Hand,
  Hammer,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Scissors,
  Swords,
  Trash2,
  Undo2,
  Upload,
  Wrench,
} from 'lucide-react';
import { MELEE_PRESETS, useMeleeStore } from '../store/useMeleeStore';
import type { ActiveGizmoTarget, FingerPoints, MeleeManifest } from '../types/melee';
import { disposeObjectTree } from '../../../../src/blades/geometryUtils.ts';
import { buildMeleeWeapon, exportMeleeKhrGlb } from '../../../../src/blades/buildMeleeWeapon.ts';
import {
  enumerateMeshes,
  restoreOriginalScene,
  simplifyStaticScene,
} from '../import/assetTools';

function Slider({ label, value, min, max, step, onChange, unit = 'm' }: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  unit?: string;
}) {
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  return (
    <label className="block text-[12px] text-slate-300">
      <span className="mb-1 flex items-center justify-between gap-3">
        <span>{label}</span>
        <output className="font-mono tabular-nums text-slate-100">{value.toFixed(digits)} {unit}</output>
      </span>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-5 w-full cursor-pointer accent-amber-400 focus-visible:outline-2 focus-visible:outline-cyan-300"
      />
    </label>
  );
}

function Section({ title, children, open = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group border-t border-slate-800/90 pt-3">
      <summary className="mb-3 cursor-pointer list-none text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400 transition-colors hover:text-amber-300 focus-visible:outline-2 focus-visible:outline-cyan-300">
        {title}<span className="float-right text-slate-600 group-open:rotate-45">+</span>
      </summary>
      <div className="space-y-3">{children}</div>
    </details>
  );
}

const FINGER_KEYS: (keyof FingerPoints)[] = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const BLADE_KINDS = new Set(['short_sword', 'long_sword', 'heavy_sword', 'scimitar', 'dagger', 'spear', 'hatchet', 'bright_saber']);

function safeFilename(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'khr_melee';
}

export function ControlPanel({ exportGroupRef }: { exportGroupRef: React.RefObject<THREE.Group | null> }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const store = useMeleeStore();
  const { params, glb } = store;

  const buildManifest = (): MeleeManifest => ({
    schema: 'khr-melee/v1',
    name: store.weaponName,
    convention: { origin: 'primary_palm', tip: '+Y', handle: '-Y', edge: '+Z', flats: '+-X' },
    handedness: store.handedness,
    primaryHand: store.primaryHand,
    offHand: store.handedness === '2H' ? store.offHand : null,
    source: store.sourceMode === 'kolmo'
      ? { mode: 'kolmo', parameters: store.params }
      : { mode: 'glb', importedName: store.glb.name ?? 'imported' },
    physicsPreview: store.params.kind === 'chainsaw' ? 'rapier-velocity-servo-jointed-chain' : undefined,
  });

  const download = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportJson = () => {
    download(
      new Blob([JSON.stringify(buildManifest(), null, 2)], { type: 'application/json' }),
      `${safeFilename(store.weaponName)}.khr-melee.json`,
    );
    store.setNotice('Grip manifest downloaded.');
  };

  const handleExportGlb = async () => {
    const restPose = store.params.kind === 'chainsaw' && store.workspaceMode === 'physics'
      ? buildMeleeWeapon(store.params, store.primaryHand, store.offHand)
      : null;
    const target = restPose ?? exportGroupRef.current;
    if (!target) {
      store.setNotice('Nothing is ready to export yet.');
      return;
    }
    const manifest = buildManifest();
    target.userData.khrMelee = manifest;
    try {
      const khrRoot = store.sourceMode === 'kolmo'
        ? (restPose ?? (target.children[0] ?? target))
        : target;
      const buffer = await exportMeleeKhrGlb(khrRoot, store.params, manifest);
      download(new Blob([buffer], { type: 'model/gltf-binary' }), `${safeFilename(store.weaponName)}.glb`);
      store.setNotice(
        restPose
          ? 'Rest-pose KHR physics GLB exported independently of the physics world.'
          : 'KHR physics GLB with polyhedral inertia and named palm/finger sockets downloaded.',
      );
    } catch (error) {
      store.setNotice(`GLB export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (restPose) disposeObjectTree(restPose);
    }
  };

  const importFile = async (file: File) => {
    if (file.size > 30 * 1024 * 1024) {
      store.updateGlb({ error: 'Keep import files under 30 MB for this browser workbench.' });
      return;
    }
    store.updateGlb({ status: `Loading ${file.name}…`, error: null });
    try {
      const buffer = await file.arrayBuffer();
      const gltf = await new GLTFLoader().parseAsync(buffer, '');
      let meshCount = 0;
      gltf.scene.traverse((object) => { if (object instanceof THREE.Mesh) meshCount++; });
      if (!meshCount) throw new Error('The file contains no static meshes.');
      if (store.glbScene) disposeObjectTree(store.glbScene);
      store.setGlbScene(gltf.scene, file.name, file.size);
    } catch (error) {
      store.updateGlb({ status: '', error: `Import failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  };

  const refreshImportedParts = (status: string) => {
    if (!store.glbScene) return;
    const fresh = enumerateMeshes(store.glbScene);
    const parts = fresh.map((part) => {
      const previous = store.glb.parts.find((entry) => entry.id === part.id);
      return previous ? { ...part, removed: previous.removed, visible: previous.visible, isGrip: previous.isGrip } : part;
    });
    store.updateGlb({ parts, status, error: null });
    store.setTriangleCount(parts.filter((part) => part.visible && !part.removed).reduce((sum, part) => sum + part.triangles, 0));
  };

  const decimate = () => {
    if (!store.glbScene) return;
    try {
      const report = simplifyStaticScene(store.glbScene, store.decimateRatio);
      const skipped = report.skipped.length ? ` · skipped ${report.skipped.length}` : '';
      refreshImportedParts(`Decimated ${report.before.toLocaleString()} → ${report.after.toLocaleString()} tris${skipped}`);
    } catch (error) {
      store.updateGlb({ error: `Decimation failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  };

  const restore = () => {
    if (!store.glbScene) return;
    restoreOriginalScene(store.glbScene);
    store.updateGlb({ guillotineEnabled: false });
    refreshImportedParts('Original imported geometry restored.');
  };

  return (
    <aside className="flex h-full w-[350px] shrink-0 flex-col border-l border-slate-800 bg-[#0c1220] text-[12px] text-slate-200 max-lg:w-[310px] max-md:absolute max-md:right-0 max-md:top-0 max-md:z-20 max-md:h-full max-md:w-[min(350px,92vw)]">
      <div className="border-b border-slate-800 px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Hammer aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-400" />
            <input
              aria-label="Weapon name"
              value={store.weaponName}
              onChange={(event) => store.setWeaponName(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[12px] font-bold uppercase tracking-[0.13em] text-slate-100 outline-none focus-visible:ring-1 focus-visible:ring-cyan-300"
            />
          </div>
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-cyan-300">{store.triangleCount.toLocaleString()} tris</span>
        </div>
        <div className="mt-2 flex gap-1">
          <button title="Toggle grid" aria-label="Toggle grid" onClick={() => store.toggleFlag('showGrid')} className={`rounded px-2 py-1 ${store.showGrid ? 'bg-amber-400/15 text-amber-300' : 'text-slate-500 hover:text-slate-200'}`}><Grid3X3 className="h-3.5 w-3.5" /></button>
          <button title="Toggle axes" aria-label="Toggle axes" onClick={() => store.toggleFlag('showAxes')} className={`rounded px-2 py-1 text-[10px] font-bold ${store.showAxes ? 'bg-amber-400/15 text-amber-300' : 'text-slate-500 hover:text-slate-200'}`}>XYZ</button>
          <button title="Toggle wireframe" aria-label="Toggle wireframe" onClick={() => store.toggleFlag('showWireframe')} className={`rounded px-2 py-1 text-[10px] font-bold ${store.showWireframe ? 'bg-amber-400/15 text-amber-300' : 'text-slate-500 hover:text-slate-200'}`}>WIRE</button>
          <button title="Toggle turntable" aria-label="Toggle turntable" onClick={() => store.toggleFlag('turntable')} className={`rounded px-2 py-1 ${store.turntable ? 'bg-amber-400/15 text-amber-300' : 'text-slate-500 hover:text-slate-200'}`}><RotateCw className="h-3.5 w-3.5" /></button>
        </div>
        {store.siBoundsMessage && (
          <div className="mt-1.5 font-mono text-[9px] text-cyan-300/90">{store.siBoundsMessage}</div>
        )}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        <div className="grid grid-cols-2 gap-1.5">
          <button onClick={() => store.setSourceMode('kolmo')} className={`flex min-h-9 items-center justify-center gap-1.5 rounded border px-2 py-1.5 font-semibold transition-colors ${store.sourceMode === 'kolmo' ? 'border-amber-400 bg-amber-400/15 text-amber-300' : 'border-slate-700 bg-slate-900/60 text-slate-400 hover:border-slate-500'}`}><Wrench className="h-3.5 w-3.5" /> Kolmo CAD</button>
          <button onClick={() => store.setSourceMode('glb')} className={`flex min-h-9 items-center justify-center gap-1.5 rounded border px-2 py-1.5 font-semibold transition-colors ${store.sourceMode === 'glb' ? 'border-amber-400 bg-amber-400/15 text-amber-300' : 'border-slate-700 bg-slate-900/60 text-slate-400 hover:border-slate-500'}`}><Upload className="h-3.5 w-3.5" /> Import GLB</button>
        </div>

        <button
          onClick={() => store.setWorkspaceMode('fps')}
          className="flex min-h-10 w-full items-center justify-center gap-2 rounded border border-cyan-400/60 bg-cyan-400/15 px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-cyan-200 transition-colors hover:bg-cyan-400/25"
        >
          <Swords className="h-4 w-4 text-amber-300" /> Launch FPS Smash Yard (1–9 Weapons)
        </button>

        {store.workspaceMode === 'cad' && (
          <div className="grid grid-cols-4 gap-1 rounded border border-slate-800 bg-[#050810]/70 p-1">
            <button onClick={() => store.triggerSwing()} className="min-h-8 rounded bg-amber-400 px-2 py-1 text-[10px] font-bold text-slate-950 hover:bg-amber-300">Swing</button>
            <button onClick={() => store.setPreviewAction(store.previewAction === 'parry' ? 'idle' : 'parry')} className={`min-h-8 rounded px-2 py-1 text-[10px] font-bold ${store.previewAction === 'parry' ? 'bg-cyan-300 text-slate-950' : 'bg-slate-800 text-slate-300 hover:text-white'}`}>Parry</button>
            <button onClick={() => store.setPreviewAction('idle')} className={`min-h-8 rounded px-2 py-1 text-[10px] font-bold ${store.previewAction === 'idle' ? 'bg-slate-700 text-white' : 'bg-slate-800 text-slate-400'}`}>Rest</button>
            <button onClick={() => store.toggleRangeDummy()} className={`min-h-8 rounded px-2 py-1 text-[10px] font-bold ${store.showRangeDummy ? 'bg-cyan-400/20 text-cyan-300' : 'bg-slate-800 text-slate-500'}`}>Dummy</button>
          </div>
        )}

        <div className="flex items-center justify-between rounded border border-slate-800 bg-[#050810]/70 px-2.5 py-1.5">
          <span className="flex items-center gap-1.5 text-slate-400"><Hand className="h-3.5 w-3.5 text-amber-400" /> Hold mode</span>
          <div className="flex gap-1">
            {(['1H', '2H'] as const).map((handedness) => <button key={handedness} onClick={() => store.setHandedness(handedness)} className={`min-w-9 rounded px-2 py-1 text-[11px] font-bold ${store.handedness === handedness ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-400 hover:text-slate-100'}`}>{handedness}</button>)}
          </div>
        </div>

        {store.sourceMode === 'kolmo' ? (
          <>
            <Section title="Parametric presets" open>
              <div className="grid grid-cols-2 gap-1">
                {MELEE_PRESETS.map((preset) => <button key={preset.id} onClick={() => store.applyPreset(preset.id)} className={`min-h-9 truncate rounded border px-2 py-1.5 text-left text-[11px] transition-colors ${store.params.kind === preset.params.kind ? 'border-amber-400/70 bg-amber-400/10 text-amber-200' : 'border-slate-800 bg-slate-900/50 text-slate-300 hover:border-amber-400/40 hover:text-amber-200'}`}>{preset.label}</button>)}
              </div>
            </Section>

            {BLADE_KINDS.has(params.kind) && (
              <Section title={params.kind === 'bright_saber' ? 'Energy blade · +Y' : 'Blade / head · +Y tip · +Z edge'} open>
                <Slider label="Length" value={params.bladeLength} min={0.12} max={1.5} step={0.01} onChange={(value) => store.updateParam('bladeLength', value)} />
                <Slider label="Width" value={params.bladeWidth} min={0.02} max={0.25} step={0.005} onChange={(value) => store.updateParam('bladeWidth', value)} />
                {params.kind !== 'bright_saber' && <>
                  <Slider label="Thickness" value={params.bladeThickness} min={0.006} max={0.06} step={0.002} onChange={(value) => store.updateParam('bladeThickness', value)} />
                  <Slider label="Bevel" value={params.bladeBevel} min={0.002} max={0.06} step={0.002} onChange={(value) => store.updateParam('bladeBevel', value)} />
                  <Slider label="Taper" value={params.bladeTaper} min={0.1} max={1.2} step={0.02} onChange={(value) => store.updateParam('bladeTaper', value)} />
                  <Slider label="Curve +Z" value={params.bladeCurve} min={-0.1} max={0.3} step={0.01} onChange={(value) => store.updateParam('bladeCurve', value)} />
                  <Slider label="Tip length" value={params.tipLength} min={0.02} max={0.3} step={0.01} onChange={(value) => store.updateParam('tipLength', value)} />
                  <Slider label="Blade segments" value={params.bladeSegments} min={2} max={16} step={1} unit="seg" onChange={(value) => store.updateParam('bladeSegments', value)} />
                </>}
                {params.kind === 'bright_saber' && <div className="flex items-center justify-between gap-3">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={params.saberIgnited} onChange={(event) => store.updateParam('saberIgnited', event.target.checked)} className="h-4 w-4 accent-cyan-300" /> Ignited</label>
                  <input aria-label="Saber light color" type="color" value={params.saberColor} onChange={(event) => store.updateParam('saberColor', event.target.value)} className="h-8 w-14 cursor-pointer rounded border border-slate-700 bg-slate-900" />
                </div>}
              </Section>
            )}

            {['crowbar', 'tire_iron', 'cane'].includes(params.kind) && <Section title="Tool body" open>
              <Slider label="Working length" value={params.bladeLength} min={0.2} max={1.1} step={0.01} onChange={(value) => store.updateParam('bladeLength', value)} />
              {params.kind === 'cane' && <Slider label="Hook radius" value={params.bladeCurve} min={0.045} max={0.16} step={0.005} onChange={(value) => store.updateParam('bladeCurve', value)} />}
            </Section>}

            {['spear', 'mace', 'hatchet'].includes(params.kind) && <Section title="Shaft and head" open>
              <Slider label="Shaft length" value={params.shaftLength} min={0.12} max={1.5} step={0.01} onChange={(value) => store.updateParam('shaftLength', value)} />
              {params.kind === 'mace' && <>
                <Slider label="20-face core radius" value={params.maceRadius} min={0.06} max={0.18} step={0.005} onChange={(value) => store.updateParam('maceRadius', value)} />
                <Slider label="Pyramid spike length" value={params.spikeLength} min={0.02} max={0.12} step={0.005} onChange={(value) => store.updateParam('spikeLength', value)} />
              </>}
            </Section>}

            {params.kind === 'chainsaw' && <Section title="Chainsaw assembly + physics" open>
              <Slider label="Guide bar length" value={params.bladeLength} min={0.3} max={1} step={0.01} onChange={(value) => store.updateParam('bladeLength', value)} />
              <Slider label="Chain link count" value={params.chainsawLinks} min={16} max={48} step={2} unit="links" onChange={(value) => store.updateParam('chainsawLinks', value)} />
              <div className="grid grid-cols-2 gap-1 rounded border border-slate-800 bg-[#050810]/70 p-1">
                <button onClick={() => store.setWorkspaceMode('cad')} className={`min-h-9 rounded px-2 py-1.5 font-bold ${store.workspaceMode === 'cad' ? 'bg-amber-400 text-slate-950' : 'text-slate-400 hover:text-slate-100'}`}>CAD rest pose</button>
                <button onClick={() => store.setWorkspaceMode('physics')} className={`min-h-9 rounded px-2 py-1.5 font-bold ${store.workspaceMode === 'physics' ? 'bg-cyan-300 text-slate-950' : 'text-slate-400 hover:text-cyan-200'}`}>Physics yard</button>
              </div>
              {store.workspaceMode === 'physics' && <div className="space-y-3 border-l border-cyan-300/40 pl-3">
                <p className="text-[10px] leading-relaxed text-cyan-100">Dynamic rigid links + revolute joints + velocity-servo drive and radial guide damping. Loose blocks collide with the chain and fixed guide bar.</p>
                <output data-testid="chain-telemetry" className="block font-mono text-[10px] tabular-nums text-cyan-300">{store.physicsTelemetry.links} links · {store.physicsTelemetry.speed.toFixed(2)} m/s · {store.physicsTelemetry.hits ?? 0} cuts · {(store.physicsTelemetry.damage ?? 0).toFixed(1)} dmg</output>
                <Slider label="Chain throttle" value={store.throttle} min={0} max={1} step={0.05} unit="power" onChange={store.setThrottle} />
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={store.togglePhysicsPaused} className="flex min-h-9 items-center justify-center gap-1.5 rounded bg-cyan-300 px-2 py-1.5 font-bold text-slate-950 hover:bg-cyan-200">{store.physicsPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}{store.physicsPaused ? 'Resume' : 'Pause'}</button>
                  <button onClick={store.resetPhysics} className="flex min-h-9 items-center justify-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:border-cyan-300"><RotateCcw className="h-3.5 w-3.5" /> Reset</button>
                </div>
              </div>}
            </Section>}

            <Section title="Guard · grip · pommel" open>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-slate-400">Guard<select value={params.guardStyle} onChange={(event) => store.updateParam('guardStyle', event.target.value as typeof params.guardStyle)} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200"><option value="cross">Cross</option><option value="slab">Slab</option><option value="disk">Disk</option><option value="none">None</option></select></label>
                <label className="text-slate-400">Pommel<select value={params.pommelStyle} onChange={(event) => store.updateParam('pommelStyle', event.target.value as typeof params.pommelStyle)} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200"><option value="disk">Disk</option><option value="ring">Ring</option><option value="ball">Ball</option><option value="hook">Hook</option><option value="none">None</option></select></label>
              </div>
              <Slider label="Guard width" value={params.guardWidth} min={0.04} max={0.3} step={0.005} onChange={(value) => store.updateParam('guardWidth', value)} />
              <Slider label="Grip length" value={params.gripLength} min={0.08} max={0.45} step={0.005} onChange={(value) => store.updateParam('gripLength', value)} />
              <Slider label="Grip radius" value={params.gripRadius} min={0.01} max={0.04} step={0.001} onChange={(value) => store.updateParam('gripRadius', value)} />
              <Slider label="Grip N-gon" value={params.gripSides} min={5} max={20} step={1} unit="sides" onChange={(value) => store.updateParam('gripSides', value)} />
              <Slider label="Wrap ribs" value={params.gripRibs} min={0} max={14} step={1} unit="ribs" onChange={(value) => store.updateParam('gripRibs', value)} />
            </Section>
          </>
        ) : (
          <>
            <Section title="Static asset gate" open>
              <input ref={fileInputRef} type="file" accept=".glb,.gltf" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = ''; }} />
              <button onClick={() => fileInputRef.current?.click()} className="min-h-11 w-full rounded border border-dashed border-amber-400/50 bg-amber-400/10 px-3 py-2 font-semibold text-amber-300 transition-colors hover:bg-amber-400/20">{glb.name ? `Replace ${glb.name}` : 'Choose .GLB / .GLTF'}</button>
              {!store.glbScene && <p className="text-[11px] leading-relaxed text-slate-400">Upload any static .GLB/.GLTF. Single-mesh swords get an automatic X-ray readout, one-click +Y alignment, Y-plane handle guillotine, and live Kolmo hilt swap.</p>}
              {glb.error && <p role="alert" className="rounded border border-red-400/30 bg-red-400/10 p-2 text-[11px] text-red-300">{glb.error}</p>}
              {glb.diagnostics && (
                <div className="space-y-1.5 rounded border border-slate-700/80 bg-[#050810]/80 p-2.5 text-[10px]">
                  <div className="flex items-center justify-between gap-2 font-mono text-slate-200">
                    <span>{glb.diagnostics.isSingleMesh ? '1 fused mesh' : `${glb.diagnostics.meshCount} meshes`} · {glb.diagnostics.totalTriangles.toLocaleString()} tris</span>
                    <span className="text-cyan-300">{glb.diagnostics.fileBytes > 0 ? `${(glb.diagnostics.fileBytes / (1024 * 1024)).toFixed(1)} MB` : 'loaded'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono text-slate-400">
                    <span>{glb.diagnostics.textureCount} {glb.diagnostics.textureCount === 1 ? 'texture' : 'textures'} · longest axis +{glb.diagnostics.longestAxis}</span>
                    <span>{glb.diagnostics.sizeM.map((v) => v.toFixed(2)).join('×')}m</span>
                  </div>
                  {glb.diagnostics.fileBytes > 2 * 1024 * 1024 && glb.diagnostics.totalTriangles < 5000 && (
                    <div className="rounded bg-cyan-400/10 px-2 py-1 text-[10px] text-cyan-200">
                      Low-poly geometry ({glb.diagnostics.totalTriangles.toLocaleString()} tris) — file size is driven by {glb.diagnostics.textureCount} embedded textures.
                    </div>
                  )}
                  <button
                    onClick={() => store.alignGlbToPlusY()}
                    className={`min-h-8 w-full rounded px-2 py-1 font-bold transition-colors ${glb.diagnostics.longestAxis !== 'Y' ? 'bg-amber-400 text-slate-950 hover:bg-amber-300' : 'border border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-400'}`}
                  >
                    {glb.diagnostics.longestAxis !== 'Y' ? `Align +${glb.diagnostics.longestAxis} → +Y & center palm` : 'Re-center along +Y palm origin'}
                  </button>
                </div>
              )}
              {glb.status && <p role="status" className="text-[11px] leading-relaxed text-emerald-300">{glb.status}</p>}
            </Section>

            {store.glbScene && <>
              <Section title="Hilt surgery · guillotine & Kolmo swap" open>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => store.setGlbGuillotine(!glb.guillotineEnabled)}
                    className={`flex min-h-9 items-center justify-center gap-1.5 rounded border px-2 py-1.5 text-[11px] font-bold transition-colors ${glb.guillotineEnabled ? 'border-cyan-300 bg-cyan-300/20 text-cyan-200' : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-300'}`}
                  >
                    <Scissors className="h-3.5 w-3.5" /> {glb.guillotineEnabled ? 'Guillotine ON' : 'Cut handle Y'}
                  </button>
                  <button
                    onClick={() => store.updateGlb({ replaceHilt: !glb.replaceHilt })}
                    className={`flex min-h-9 items-center justify-center gap-1.5 rounded border px-2 py-1.5 text-[11px] font-bold transition-colors ${glb.replaceHilt ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-400'}`}
                  >
                    <Wrench className="h-3.5 w-3.5" /> {glb.replaceHilt ? 'Kolmo Hilt ON' : 'Add Kolmo Hilt'}
                  </button>
                </div>

                {glb.guillotineEnabled && (
                  <div className="space-y-2 rounded border border-cyan-400/30 bg-cyan-400/5 p-2">
                    <Slider
                      label="Keep blade above Y"
                      value={glb.cutY}
                      min={Number(glb.yRange[0].toFixed(3))}
                      max={Number(glb.yRange[1].toFixed(3))}
                      step={0.005}
                      onChange={(value) => store.setGlbGuillotine(true, value)}
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        onClick={() => store.setGlbGuillotine(true, Number((params.gripLength * 0.5).toFixed(3)))}
                        className="min-h-8 rounded border border-cyan-400/40 bg-slate-900 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-400/15"
                      >
                        Snap to guard Y
                      </button>
                      <button
                        onClick={() => store.setGlbGuillotine(false)}
                        className="flex min-h-8 items-center justify-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-300"
                      >
                        <Undo2 className="h-3 w-3" /> Uncut mesh
                      </button>
                    </div>
                  </div>
                )}

                {(glb.replaceHilt || glb.parts.some((part) => part.isGrip)) && (
                  <div className="space-y-2.5 rounded border border-amber-400/30 bg-amber-400/5 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-300">Kolmo Hilt Preset</span>
                      <label className="flex items-center gap-1.5 text-[10px] text-slate-300">
                        <input
                          type="checkbox"
                          checked={glb.includeGuard}
                          onChange={(event) => store.updateGlb({ includeGuard: event.target.checked })}
                          className="h-3.5 w-3.5 accent-amber-400"
                        />
                        Include guard
                      </label>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {MELEE_PRESETS.filter((p) => ['short_sword', 'long_sword', 'heavy_sword', 'scimitar', 'dagger', 'bright_saber'].includes(p.id)).map((preset) => (
                        <button
                          key={preset.id}
                          onClick={() => store.applyHiltPreset(preset.id)}
                          className="min-h-7 truncate rounded border border-slate-700 bg-slate-900/80 px-1.5 py-1 text-[10px] text-slate-200 hover:border-amber-400 hover:text-amber-200"
                        >
                          {preset.label.replace('Compact ', '').replace('Curve ', '').replace('Two-Hander', '2H')}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-slate-400">Guard<select value={params.guardStyle} onChange={(event) => store.updateParam('guardStyle', event.target.value as typeof params.guardStyle)} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"><option value="cross">Cross</option><option value="slab">Slab</option><option value="disk">Disk</option><option value="none">None</option></select></label>
                      <label className="text-slate-400">Pommel<select value={params.pommelStyle} onChange={(event) => store.updateParam('pommelStyle', event.target.value as typeof params.pommelStyle)} className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"><option value="disk">Disk</option><option value="ring">Ring</option><option value="ball">Ball</option><option value="hook">Hook</option><option value="none">None</option></select></label>
                    </div>
                    {glb.includeGuard && (
                      <Slider label="Guard width" value={params.guardWidth} min={0.04} max={0.3} step={0.005} onChange={(value) => store.updateParam('guardWidth', value)} />
                    )}
                    <Slider label="Grip length" value={params.gripLength} min={0.08} max={0.45} step={0.005} onChange={(value) => store.updateParam('gripLength', value)} />
                    <Slider label="Grip radius" value={params.gripRadius} min={0.01} max={0.04} step={0.001} onChange={(value) => store.updateParam('gripRadius', value)} />
                    <Slider label="Grip N-gon" value={params.gripSides} min={5} max={20} step={1} unit="sides" onChange={(value) => store.updateParam('gripSides', value)} />
                    <Slider label="Wrap ribs" value={params.gripRibs} min={0} max={14} step={1} unit="ribs" onChange={(value) => store.updateParam('gripRibs', value)} />
                  </div>
                )}
              </Section>

              <Section title={`Mesh parts · ${glb.originalTriangles.toLocaleString()} original tris`} open={!glb.diagnostics?.isSingleMesh}>
                {glb.diagnostics?.isSingleMesh && (
                  <p className="text-[10px] leading-relaxed text-slate-400">Single fused mesh — use <strong className="text-cyan-300">Cut handle Y</strong> + <strong className="text-amber-300">Kolmo Hilt</strong> above instead of deleting the whole mesh.</p>
                )}
                <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                  {glb.parts.map((part) => <div key={part.id} className={`grid grid-cols-[1fr_auto] gap-1 rounded border px-2 py-1.5 ${part.isGrip ? 'border-amber-400/40 bg-amber-400/5' : 'border-slate-800 bg-slate-900/40'}`}>
                    <div className="min-w-0"><div className="truncate text-[11px] text-slate-200">{part.name}</div><div className="font-mono text-[9px] text-slate-500">{part.triangles.toLocaleString()} tris{!part.supported ? ' · skinned' : ''}</div></div>
                    <div className="flex gap-1">
                      <button title={part.visible ? 'Hide part' : 'Show part'} aria-label={`${part.visible ? 'Hide' : 'Show'} ${part.name}`} onClick={() => store.toggleImportedPart(part.id, 'visible')} className="p-1 text-slate-400 hover:text-cyan-300">{part.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}</button>
                      {!glb.diagnostics?.isSingleMesh && (
                        <button title="Use as replaced grip" aria-label={`Tag ${part.name} as grip`} onClick={() => store.toggleImportedPart(part.id, 'isGrip')} className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${part.isGrip ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-400'}`}>GRIP</button>
                      )}
                      <button title={part.removed ? 'Restore part' : 'Remove part'} aria-label={`${part.removed ? 'Restore' : 'Remove'} ${part.name}`} onClick={() => store.toggleImportedPart(part.id, 'removed')} className={`p-1 ${part.removed ? 'text-emerald-300' : 'text-slate-400 hover:text-red-300'}`}>{part.removed ? <Undo2 className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}</button>
                    </div>
                  </div>)}
                </div>
              </Section>

              <Section title="Decimate · non-destructive">
                <Slider label="Keep geometry" value={store.decimateRatio} min={0.1} max={1} step={0.05} unit="ratio" onChange={store.setDecimateRatio} />
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={decimate} className="flex min-h-9 items-center justify-center gap-1.5 rounded bg-cyan-300 px-2 py-1.5 font-bold text-slate-950 hover:bg-cyan-200"><Scissors className="h-3.5 w-3.5" /> Decimate</button>
                  <button onClick={restore} className="flex min-h-9 items-center justify-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-300 hover:border-cyan-300"><Undo2 className="h-3.5 w-3.5" /> Restore</button>
                </div>
              </Section>

              <Section title="Orient and place">
                <div className="grid grid-cols-3 gap-1">
                  {(['X', 'Y', 'Z'] as const).map((axis, index) => <button key={axis} onClick={() => store.rotateGlbSnap(index as 0 | 1 | 2, 90)} className="min-h-9 rounded border border-slate-700 bg-slate-900 py-1 text-slate-200 hover:border-amber-400">Rot {axis} +90°</button>)}
                </div>
                <Slider label="Import scale" value={glb.scale} min={0.05} max={5} step={0.05} unit="×" onChange={(value) => store.updateGlb({ scale: value })} />
                {(['X', 'Y', 'Z'] as const).map((axis, index) => <Slider key={axis} label={`Offset ${axis}`} value={glb.offset[index]} min={-1} max={1} step={0.01} onChange={(value) => { const offset = [...glb.offset] as [number, number, number]; offset[index] = value; store.updateGlb({ offset }); }} />)}
              </Section>
            </>}
          </>
        )}

        <Section title="Palm and fingerprint contacts" open>
          <div className="flex items-center justify-between gap-2"><p className="text-[10px] leading-relaxed text-slate-500">Click a marker in the viewport, then drag its transform gizmo.</p><button onClick={store.resetGrips} className="shrink-0 text-[10px] text-amber-300 hover:underline">Reset</button></div>
          <div className="flex flex-wrap gap-1">
            <button onClick={() => store.setActiveGizmo('primary_palm')} className={`rounded px-2 py-1 text-[10px] font-bold ${store.activeGizmo === 'primary_palm' ? 'bg-amber-400 text-slate-950' : 'bg-amber-400/15 text-amber-300'}`}>1H Palm</button>
            {FINGER_KEYS.map((finger) => { const id = `primary_${finger}` as ActiveGizmoTarget; return <button key={id} onClick={() => store.setActiveGizmo(id)} className={`rounded px-2 py-1 text-[10px] capitalize ${store.activeGizmo === id ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>{finger}</button>; })}
          </div>
          {store.handedness === '2H' && <div className="flex flex-wrap gap-1">
            <button onClick={() => store.setActiveGizmo('offhand_palm')} className={`rounded px-2 py-1 text-[10px] font-bold ${store.activeGizmo === 'offhand_palm' ? 'bg-cyan-300 text-slate-950' : 'bg-cyan-400/15 text-cyan-300'}`}>2H Palm</button>
            {FINGER_KEYS.map((finger) => { const id = `offhand_${finger}` as ActiveGizmoTarget; return <button key={id} onClick={() => store.setActiveGizmo(id)} className={`rounded px-2 py-1 text-[10px] capitalize ${store.activeGizmo === id ? 'bg-cyan-300 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>{finger}</button>; })}
          </div>}
        </Section>
      </div>

      {store.notice && <button onClick={() => store.setNotice(null)} className="border-t border-slate-800 bg-cyan-400/10 px-3 py-2 text-left text-[10px] text-cyan-200" title="Dismiss notification">{store.notice}</button>}
      <div className="grid grid-cols-2 gap-2 border-t border-slate-800 p-3">
        <button onClick={handleExportGlb} className="flex min-h-10 items-center justify-center gap-1.5 rounded bg-amber-400 py-1.5 font-bold text-slate-950 transition-colors hover:bg-amber-300"><Download className="h-3.5 w-3.5" /> Export GLB</button>
        <button onClick={handleExportJson} className="flex min-h-10 items-center justify-center gap-1.5 rounded border border-slate-700 bg-slate-900 py-1.5 font-semibold text-slate-200 transition-colors hover:border-amber-400"><FileCode2 className="h-3.5 w-3.5" /> Grip JSON</button>
      </div>
    </aside>
  );
}
