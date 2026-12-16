import React, { useState } from 'react';
import { Download, Plus, Scissors, Trash2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import {
  BuiltBodyRig,
  GarmentPresetActionId,
  KhrFxTagKind,
  KhrPhysicsTagKind,
  VrmHumanoidBoneName,
  WearableBindingMode,
} from '../types/bodySchema';
import { useBodyStore } from '../store/useBodyStore';
import { triggerBinaryDownload } from '../engine/bodyExporter';
import {
  exportTaggedWearableGlb,
  parseWearableGlb,
  serializeWardrobeManifest,
} from '../engine/wearableImporter';
import { tailorStandaloneOutfitGlb } from '../engine/garment/garmentExporter';

const TAILOR_PRESETS: ReadonlyArray<readonly [GarmentPresetActionId, string, VrmHumanoidBoneName]> = [
  ['preset-tank', 'Tank Top', 'chest'],
  ['preset-crop-jacket', 'Crop Jacket', 'chest'],
  ['preset-cargo-pants', 'Cargo Pants', 'hips'],
  ['preset-denim-shorts', 'Denim Shorts', 'hips'],
  ['preset-vest', 'Tactical Vest', 'chest'],
];

const BINDING_MODES: Array<[WearableBindingMode, string]> = [
  ['weight-transfer', 'Weight Transfer (Volume)'],
  ['shrinkwrap-skin', 'Shrinkwrap (BVH XPBD)'],
  ['socket-rigid', 'Socket Rigid (Bone)'],
  ['surface-pin', 'Surface Pin'],
];

const TARGET_BONES: VrmHumanoidBoneName[] = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
];

const KHR_PHYSICS_KINDS: Array<[KhrPhysicsTagKind, string]> = [
  ['none', 'None'],
  ['holster-snap', 'holster-snap (Breakaway)'],
  ['hinge-open-close', 'hinge-open-close (Revolute)'],
  ['armor-collider', 'armor-collider (Kinematic)'],
];

const KHR_FX_KINDS: Array<[KhrFxTagKind, string]> = [
  ['none', 'None'],
  ['smoke', 'smoke'],
  ['sparkles', 'sparkles'],
  ['jetpack-exhaust', 'jetpack-exhaust'],
];

const selectCls =
  'w-full bg-[var(--surface-control)] border border-[var(--border-hairline)] rounded px-1.5 py-1 text-[11px] text-[var(--ink-primary)] hover:border-[var(--ink-muted)] focus-visible:outline-1 focus-visible:outline-[var(--accent-signal)] cursor-pointer';

export const WearableTaggerPanel: React.FC<{
  onOpenWearablePicker?: () => void;
  activeRig?: BuiltBodyRig | null;
}> = ({ onOpenWearablePicker, activeRig }) => {
  const [exportingGlb, setExportingGlb] = useState(false);
  const [tailoring, setTailoring] = useState(false);
  const [tailorPreset, setTailorPreset] = useState<GarmentPresetActionId>('preset-crop-jacket');
  const [tailorColor, setTailorColor] = useState('#2563eb');
  const { wearables, selectedId } = useBodyStore(
    useShallow((s) => ({
      wearables: s.wearableAttachments,
      selectedId: s.selectedWearableId,
    }))
  );
  const {
    addWearableAttachment,
    updateWearableTag,
    removeWearableAttachment,
    clearWearableAttachments,
    setSelectedWearableId,
    setStatusToast,
  } = useBodyStore.getState();

  const handleTailorOutfit = async () => {
    if (!activeRig || tailoring) return;
    setTailoring(true);
    try {
      const presetEntry = TAILOR_PRESETS.find((p) => p[0] === tailorPreset) ?? TAILOR_PRESETS[0];
      const { buffer, fileName, meta, minSignedClearanceMm } = await tailorStandaloneOutfitGlb(
        activeRig,
        tailorPreset,
        { colorHex: tailorColor }
      );
      const parsed = await parseWearableGlb(fileName, buffer, {
        bindingMode: 'weight-transfer',
        targetBone: presetEntry[2],
        clearanceMm: Math.round(meta.clearanceMm),
      });
      addWearableAttachment(parsed);
      setStatusToast({
        tone: 'ok',
        message: `Tailored ${fileName} (${meta.quadCount.toLocaleString()} quads, min clearance ${minSignedClearanceMm.toFixed(1)}mm).`,
      });
    } catch (error) {
      setStatusToast({
        tone: 'error',
        message: `Outfit tailor failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setTailoring(false);
    }
  };

  const selected = wearables.find((w) => w.id === selectedId) ?? wearables[0] ?? null;

  const handleExportManifest = () => {
    const json = serializeWardrobeManifest(wearables);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'wardrobe.manifest.json';
    a.click();
    URL.revokeObjectURL(url);
    setStatusToast({ tone: 'ok', message: `Exported wardrobe.manifest.json (${wearables.length} wearables).` });
  };

  const handleExportSelectedGlb = async () => {
    if (!selected) return;
    setExportingGlb(true);
    try {
      const { buffer, valid, errors } = await exportTaggedWearableGlb(selected);
      if (!valid) {
        setStatusToast({ tone: 'error', message: `KHR Wearable validation failed: ${errors[0]}` });
        return;
      }
      triggerBinaryDownload(buffer, `${selected.name}_khr_tagged.glb`);
      setStatusToast({
        tone: 'ok',
        message: `Exported ${selected.name}_khr_tagged.glb (${(buffer.byteLength / 1024).toFixed(1)} kB).`,
      });
    } finally {
      setExportingGlb(false);
    }
  };

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
          Wardrobe ({wearables.length})
        </span>
        <div className="flex items-center gap-1">
          {onOpenWearablePicker && (
            <button
              type="button"
              onClick={onOpenWearablePicker}
              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--ink-muted)] cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>+ .GLB</span>
            </button>
          )}
          {wearables.length > 0 && (
            <button
              type="button"
              onClick={clearWearableAttachments}
              title="Clear all wearables"
              className="p-1 rounded bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-rose-300 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Pure-TS 1-Outfit .GLB Tailor (BVH XPBD Shrinkwrap -> Standalone GLB) */}
      <div className="p-2 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)] space-y-1.5">
        <label htmlFor="tailor-outfit-preset" className="block text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
          Tailor Outfit (.GLB)
        </label>
        <div className="flex items-center gap-1.5">
          <select
            id="tailor-outfit-preset"
            name="tailorPreset"
            value={tailorPreset}
            onChange={(e) => setTailorPreset(e.target.value as GarmentPresetActionId)}
            className="flex-1 min-w-0 bg-[var(--surface-control)] border border-[var(--border-hairline)] rounded px-1.5 py-1 text-[11px] text-[var(--ink-primary)] cursor-pointer"
          >
            {TAILOR_PRESETS.map(([id, lbl]) => (
              <option key={id} value={id}>
                {lbl}
              </option>
            ))}
          </select>
          <input
            type="color"
            aria-label="Outfit color"
            value={tailorColor}
            onChange={(e) => setTailorColor(e.target.value)}
            className="h-6 w-7 shrink-0 rounded border border-[var(--border-hairline)] bg-transparent cursor-pointer"
          />
          <button
            type="button"
            disabled={!activeRig || tailoring}
            onClick={() => void handleTailorOutfit()}
            className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold bg-[var(--accent-signal)] text-[var(--surface-canvas)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Scissors className="w-3 h-3" />
            <span>{tailoring ? 'Fitting…' : 'Fit Outfit'}</span>
          </button>
        </div>
      </div>

      {wearables.length === 0 ? (
        <div className="p-2.5 rounded border border-dashed border-[var(--border-hairline)] text-[11px] text-[var(--ink-muted)] font-mono">
          Drop external <span className="text-[var(--ink-primary)]">.glb</span> wearables onto the viewport or click{' '}
          <span className="text-[var(--ink-primary)]">+ Wearable</span> above.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            {wearables.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setSelectedWearableId(w.id)}
                className={`px-2 py-0.5 rounded text-[11px] font-mono border cursor-pointer truncate max-w-[9.5rem] ${
                  selected?.id === w.id
                    ? 'bg-[var(--surface-control)] border-[var(--accent-signal)] text-[var(--accent-signal)]'
                    : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)]'
                }`}
              >
                {w.name}
              </button>
            ))}
          </div>

          {selected && (
            <div className="p-2 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)] space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                <label className="space-y-0.5">
                  <span className="block text-[10px] uppercase text-[var(--ink-muted)]">Binding Mode</span>
                  <select
                    className={selectCls}
                    value={selected.tag.bindingMode}
                    onChange={(e) =>
                      updateWearableTag(selected.id, { bindingMode: e.target.value as WearableBindingMode })
                    }
                  >
                    {BINDING_MODES.map(([val, lbl]) => (
                      <option key={val} value={val}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-0.5">
                  <span className="block text-[10px] uppercase text-[var(--ink-muted)]">Target Bone</span>
                  <select
                    className={selectCls}
                    value={selected.tag.targetBone}
                    onChange={(e) =>
                      updateWearableTag(selected.id, { targetBone: e.target.value as VrmHumanoidBoneName })
                    }
                  >
                    {TARGET_BONES.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Scale & Y-Offset front-and-center */}
              <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
                <label className="flex items-center justify-between gap-2">
                  <span className="text-[var(--ink-muted)]">Scale {selected.tag.scale.toFixed(2)}x</span>
                  <input
                    type="range"
                    min={0.1}
                    max={3.0}
                    step={0.02}
                    value={selected.tag.scale}
                    onChange={(e) => updateWearableTag(selected.id, { scale: Number(e.target.value) })}
                    className="w-36"
                  />
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span className="text-[var(--ink-muted)]">Y Offset {selected.tag.offset[1].toFixed(2)}m</span>
                  <input
                    type="range"
                    min={-1.5}
                    max={1.5}
                    step={0.005}
                    value={selected.tag.offset[1]}
                    onChange={(e) =>
                      updateWearableTag(selected.id, {
                        offset: [selected.tag.offset[0], Number(e.target.value), selected.tag.offset[2]],
                      })
                    }
                    className="w-36"
                  />
                </label>
                {selected.tag.bindingMode === 'shrinkwrap-skin' && (
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-muted)]">Clearance {selected.tag.clearanceMm}mm</span>
                    <input
                      type="range"
                      min={1}
                      max={18}
                      step={1}
                      value={selected.tag.clearanceMm}
                      onChange={(e) => updateWearableTag(selected.id, { clearanceMm: Number(e.target.value) })}
                      className="w-36"
                    />
                  </label>
                )}
              </div>

              <details className="text-[11px]">
                <summary className="cursor-pointer text-[10px] uppercase tracking-wider text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
                  Fine X / Z &amp; Rotation
                </summary>
                <div className="pt-1.5 space-y-1 font-mono tabular-nums">
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-muted)]">X {selected.tag.offset[0].toFixed(2)}m</span>
                    <input
                      type="range"
                      min={-1.0}
                      max={1.0}
                      step={0.005}
                      value={selected.tag.offset[0]}
                      onChange={(e) =>
                        updateWearableTag(selected.id, {
                          offset: [Number(e.target.value), selected.tag.offset[1], selected.tag.offset[2]],
                        })
                      }
                      className="w-36"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-muted)]">Z {selected.tag.offset[2].toFixed(2)}m</span>
                    <input
                      type="range"
                      min={-1.0}
                      max={1.0}
                      step={0.005}
                      value={selected.tag.offset[2]}
                      onChange={(e) =>
                        updateWearableTag(selected.id, {
                          offset: [selected.tag.offset[0], selected.tag.offset[1], Number(e.target.value)],
                        })
                      }
                      className="w-36"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-muted)]">Yaw {selected.tag.rotationDeg[1].toFixed(0)}°</span>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={5}
                      value={selected.tag.rotationDeg[1]}
                      onChange={(e) =>
                        updateWearableTag(selected.id, {
                          rotationDeg: [
                            selected.tag.rotationDeg[0],
                            Number(e.target.value),
                            selected.tag.rotationDeg[2],
                          ],
                        })
                      }
                      className="w-36"
                    />
                  </label>
                </div>
              </details>

              {/* KHR_physics_rigid_bodies & @khr3/body FX Tagging */}
              <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[var(--border-hairline)]">
                <label className="space-y-0.5">
                  <span className="block text-[10px] uppercase text-[var(--ink-muted)]">KHR Physics</span>
                  <select
                    className={selectCls}
                    value={selected.tag.khrPhysics.kind}
                    onChange={(e) =>
                      updateWearableTag(selected.id, {
                        khrPhysics: { ...selected.tag.khrPhysics, kind: e.target.value as KhrPhysicsTagKind },
                      })
                    }
                  >
                    {KHR_PHYSICS_KINDS.map(([val, lbl]) => (
                      <option key={val} value={val}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-0.5">
                  <span className="block text-[10px] uppercase text-[var(--ink-muted)]">@khr3/body FX</span>
                  <select
                    className={selectCls}
                    value={selected.tag.khrFx.kind}
                    onChange={(e) =>
                      updateWearableTag(selected.id, {
                        khrFx: { ...selected.tag.khrFx, kind: e.target.value as KhrFxTagKind },
                      })
                    }
                  >
                    {KHR_FX_KINDS.map(([val, lbl]) => (
                      <option key={val} value={val}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {selected.tag.khrPhysics.kind !== 'none' && (
                <div className="space-y-1 font-mono tabular-nums text-[11px]">
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-muted)]">Mass {selected.tag.khrPhysics.massKg.toFixed(2)}kg</span>
                    <input
                      type="range"
                      min={0.05}
                      max={10}
                      step={0.05}
                      value={selected.tag.khrPhysics.massKg}
                      onChange={(e) =>
                        updateWearableTag(selected.id, {
                          khrPhysics: { ...selected.tag.khrPhysics, massKg: Number(e.target.value) },
                        })
                      }
                      className="w-36"
                    />
                  </label>
                </div>
              )}

              {selected.tag.khrFx.kind !== 'none' && (
                <div className="space-y-1 font-mono tabular-nums text-[11px]">
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-muted)]">FX Rate {selected.tag.khrFx.rate.toFixed(1)}x</span>
                    <input
                      type="range"
                      min={0.2}
                      max={3.0}
                      step={0.1}
                      value={selected.tag.khrFx.rate}
                      onChange={(e) =>
                        updateWearableTag(selected.id, {
                          khrFx: { ...selected.tag.khrFx, rate: Number(e.target.value) },
                        })
                      }
                      className="w-36"
                    />
                  </label>
                </div>
              )}

              <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-[var(--border-hairline)]">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={exportingGlb}
                    onClick={() => void handleExportSelectedGlb()}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-[var(--surface-control)] border border-[var(--accent-valid)] text-[var(--accent-valid)] hover:bg-[var(--accent-valid)] hover:text-[var(--surface-canvas)] cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>{exportingGlb ? '…' : 'Tagged .GLB'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportManifest}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--ink-muted)] cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>Manifest .JSON</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => removeWearableAttachment(selected.id)}
                  className="px-1.5 py-0.5 rounded text-[10px] border border-rose-500/40 text-rose-300 hover:bg-rose-950/40 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
};
