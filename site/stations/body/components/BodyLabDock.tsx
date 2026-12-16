import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { PanelRightClose, Upload } from 'lucide-react';
import {
  ArmoryArchetypePropId,
  BuiltBodyRig,
  EcctrlAnimClipName,
  TestWeaponPropId,
} from '../types/bodySchema';
import type { MuzzleAttachmentId, OpticAttachmentId } from '@khr3/launchers';
import { ECCTRL_CLIP_NAMES } from '../engine/locomotionClips';
import {
  KOLMO_CHARACTER_PRESETS,
  loadKolmoCharacterBuffer,
  type KolmoCharacterPreset,
} from '../engine/sampleAssets';
import { DEFAULT_KOLMO_BODY_RECIPE } from '../engine/people/kolmoBodyCompiler';
import { useBodyStore } from '../store/useBodyStore';
import { WearableTaggerPanel } from './WearableTaggerPanel';
import { KolmogorovPeoplePanel } from './KolmogorovPeoplePanel';

const WEAPON_PROPS: Array<[TestWeaponPropId, string]> = [
  ['none', 'Unarmed'],
  ['pistol', 'Pistol 9mm'],
  ['revolver', 'Revolver .44'],
  ['smg', 'Roller SMG'],
  ['shotgun', 'Pump 12ga'],
  ['bolt-rifle', 'Bolt 7.62'],
  ['rotary-gl', 'Rotary 40mm'],
  ['rpg', 'RPG 85mm'],
];

const ARENA_WEAPONS: Array<[ArmoryArchetypePropId, string]> = [
  ['pistol', '1 Pistol'],
  ['revolver', '2 Revolver'],
  ['smg', '3 SMG'],
  ['shotgun', '4 Shotgun'],
  ['bolt-rifle', '5 Bolt 7.62'],
  ['rotary-gl', '6 GL 40mm'],
  ['rpg', '7 RPG'],
];

const ARENA_OPTICS: Array<[OpticAttachmentId, string]> = [
  ['iron', 'Irons'],
  ['red-dot', 'Red Dot'],
  ['holographic', 'Holo'],
  ['zoom-scope', '4x Scope'],
];

const ARENA_MUZZLES: Array<[MuzzleAttachmentId, string]> = [
  ['standard', 'Std'],
  ['compensator', 'Comp'],
  ['suppressor', 'Supp'],
];

const pill = (active: boolean) =>
  `px-2 py-0.5 rounded text-[11px] font-medium border transition-colors cursor-pointer focus-visible:outline-1 focus-visible:outline-[var(--accent-signal)] ${
    active
      ? 'bg-[var(--surface-control)] border-[var(--accent-signal)] text-[var(--accent-signal)]'
      : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:bg-[var(--surface-control)] hover:border-[var(--ink-muted)]'
  }`;

export interface BodyLabDockProps {
  activeRig: BuiltBodyRig | null;
  onOpenBodyPicker: () => void;
  onOpenWearablePicker: () => void;
}

export const BodyLabDock: React.FC<BodyLabDockProps> = ({
  activeRig,
  onOpenBodyPicker,
  onOpenWearablePicker,
}) => {
  const s = useBodyStore(
    useShallow((st) => ({
      workspace: st.workspace,
      inspectorOpen: st.inspectorOpen,
      anthro: st.anthropometrics,
      uploadedBody: st.uploadedBody,
      expressionPreset: st.expressionPreset,
      wireframe: st.wireframe,
      showSkeleton: st.showSkeleton,
      showColliders: st.showColliders,
      showSockets: st.showSockets,
      showSpringGizmos: st.showSpringGizmos,
      springEnabled: st.springEnabled,
      springStiffnessMul: st.springStiffnessMul,
      springDragMul: st.springDragMul,
      springGravityMul: st.springGravityMul,
      windStrength: st.windStrength,
      turntableSpin: st.turntableSpin,
      weaponProp: st.weaponProp,
      ikEnabled: st.ikEnabled,
      twoHandIk: st.twoHandIk,
      forearmRollEnabled: st.forearmRollEnabled,
      fingerPoseTag: st.fingerPoseTag,
      triggerSqueeze: st.triggerSqueeze,
      adsEyePreview: st.adsEyePreview,
      previewClip: st.previewClip,
      ragdollActive: st.ragdollActive,
      arenaPerspective: st.arenaPerspective,
      arenaWeapon: st.arenaWeapon,
      arenaOptic: st.arenaOptic,
      arenaMuzzle: st.arenaMuzzle,
      arenaAmmoText: st.arenaAmmoText,
      arenaScore: st.arenaScore,
      ragdollImpulseN: st.ragdollImpulseN,
      lastHitReport: st.lastHitReport,
      lastExportReport: st.lastExportReport,
      garmentTool: st.garmentTool,
      garmentMirrorX: st.garmentMirrorX,
      garmentLayer: st.garmentLayer,
      garmentFabric: st.garmentFabric,
      garmentInflateMm: st.garmentInflateMm,
      garmentShrinkRatio: st.garmentShrinkRatio,
      garmentTargetQuads: st.garmentTargetQuads,
      garmentColorHex: st.garmentColorHex,
      garmentGravityDrape: st.garmentGravityDrape,
      garmentStatsText: st.garmentStatsText,
      equippedGarments: st.equippedGarments,
    }))
  );

  const act = useBodyStore.getState();

  const loadKolmoPreset = async (preset: KolmoCharacterPreset) => {
    try {
      const buffer = await loadKolmoCharacterBuffer(preset);
      act.patchAnthropometrics({ heightM: preset.heightM, scaleMultiplier: 1.0 });
      act.patchKolmoBodyRecipe({
        ...DEFAULT_KOLMO_BODY_RECIPE,
        heightM: preset.heightM,
        frameBlend: preset.id === 'kolmo-female' ? 1.0 : 0.0,
        chestLeft: preset.id === 'kolmo-female' ? 1.0 : 0.0,
        chestRight: preset.id === 'kolmo-female' ? 1.0 : 0.0,
        linkChestLR: true,
      });
      act.setUploadedBody({
        name: preset.fileName,
        ext: 'glb',
        buffer,
        uploadedAt: Date.now(),
        presetId: preset.id,
      });
    } catch (error) {
      act.setStatusToast({
        tone: 'error',
        message: `Failed to load ${preset.label}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  if (!s.inspectorOpen) return null;

  const displayHeight = activeRig?.anthropometrics.heightM ?? s.anthro.heightM;

  return (
    <aside
      aria-label="Asset pipeline inspector"
      className="w-80 max-w-[88vw] shrink-0 border-l border-[var(--border-hairline)] bg-[var(--surface-dock)] flex flex-col min-h-0 text-xs select-none"
    >
      {/* Inspector Header */}
      <div className="h-9 px-3 shrink-0 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
        <div className="min-w-0 truncate">
          <span className="text-[var(--ink-primary)] font-semibold uppercase">{s.workspace}</span>
          <span className="text-[var(--ink-muted)]"> · {displayHeight.toFixed(2)}m · {s.anthro.totalMassKg.toFixed(0)}kg</span>
        </div>
        <button
          type="button"
          onClick={() => act.setInspectorOpen(false)}
          title="Collapse side inspector"
          className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-control)] cursor-pointer"
        >
          <PanelRightClose className="w-3.5 h-3.5" />
        </button>
      </div>

      {/*Scrollable Inspector Body — Single Unified Studio Flow (Zero workspace === 'garment' tab sprawl)*/}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-3 inspector-scroll">
        {s.lastExportReport && (
          <div
            className={`px-2 py-1 rounded text-[10px] font-mono border tabular-nums ${
              s.lastExportReport.valid
                ? 'border-[var(--accent-valid)] text-[var(--accent-valid)] bg-[var(--surface-canvas)]'
                : 'border-rose-500/50 text-rose-300 bg-rose-950/30'
            }`}
          >
            {s.lastExportReport.format}: {s.lastExportReport.valid ? 'VALID' : 'ERR'} (
            {(s.lastExportReport.byteSize / 1024).toFixed(1)} kB)
          </div>
        )}

        {s.workspace !== 'arena' && (
          <>
            <section className="space-y-2 pb-3 border-b border-[var(--border-hairline)]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Character (.GLB / .VRM)
                </span>
                <button
                  type="button"
                  onClick={onOpenBodyPicker}
                  className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--ink-muted)] cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  <span>Import</span>
                </button>
              </div>

              <div className="px-2 py-1.5 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)] font-mono text-[11px] flex items-center justify-between gap-2">
                <span className="truncate text-[var(--ink-primary)]">{activeRig?.label ?? 'No character loaded'}</span>
                {activeRig?.triangleCount !== undefined && (
                  <span className="shrink-0 text-[10px] text-[var(--ink-muted)] tabular-nums">
                    {activeRig.triangleCount.toLocaleString()} tris
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1">
                {KOLMO_CHARACTER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={pill(activeRig?.label === preset.fileName)}
                    onClick={() => void loadKolmoPreset(preset)}
                  >
                    {preset.label.replace('Kolmo ', '')}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap gap-1 pt-0.5">
                <button
                  type="button"
                  className={pill(!s.ragdollActive && s.previewClip === 't-pose')}
                  onClick={() => act.setPreviewClip('t-pose')}
                >
                  T-Pose
                </button>
                {ECCTRL_CLIP_NAMES.slice(0, 3).map((c: EcctrlAnimClipName) => (
                  <button
                    key={c}
                    type="button"
                    className={pill(!s.ragdollActive && s.previewClip === c)}
                    onClick={() => act.setPreviewClip(c)}
                  >
                    {c.replace('_Loop', '').replace('_Fwd', '')}
                  </button>
                ))}
                {activeRig?.clips.some((c) => c.name === 'Driving_Loop') && (
                  <button
                    type="button"
                    className={pill(!s.ragdollActive && s.previewClip === 'Driving_Loop')}
                    onClick={() => act.setPreviewClip('Driving_Loop')}
                  >
                    Drive
                  </button>
                )}
                <button
                  type="button"
                  className={pill(s.ragdollActive)}
                  onClick={() => act.setRagdollActive(!s.ragdollActive)}
                >
                  {s.ragdollActive ? 'Stand' : 'Ragdoll'}
                </button>
                <button type="button" className={pill(s.wireframe)} onClick={() => act.toggleFlag('wireframe')}>
                  Wire
                </button>
                <button type="button" className={pill(s.showSkeleton)} onClick={() => act.toggleFlag('showSkeleton')}>
                  Bones
                </button>
              </div>

              {activeRig && activeRig.clips.length > 0 && (
                <div className="space-y-0.5 pt-0.5">
                  <label
                    htmlFor="studio-preview-clip"
                    className="block text-[10px] uppercase tracking-wider text-[var(--ink-muted)]"
                  >
                    Animation Clip ({activeRig.clips.length})
                  </label>
                  <select
                    id="studio-preview-clip"
                    name="previewClip"
                    value={s.previewClip}
                    onChange={(e) => act.setPreviewClip(e.target.value)}
                    className="w-full bg-[var(--surface-control)] border border-[var(--border-hairline)] rounded px-1.5 py-1 text-[11px] font-mono text-[var(--ink-primary)] focus-visible:outline-1 focus-visible:outline-[var(--accent-signal)] cursor-pointer"
                  >
                    <option value="t-pose">t-pose (Bind Rest)</option>
                    {activeRig.clips.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name} ({c.duration.toFixed(2)}s)
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </section>

            <KolmogorovPeoplePanel activeRig={activeRig} />

            <WearableTaggerPanel onOpenWearablePicker={onOpenWearablePicker} activeRig={activeRig} />

            <details className="pt-2 border-t border-[var(--border-hairline)]">
              <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
                Advanced · Weapon Grip IK &amp; SpringBone
              </summary>
              <div className="pt-2 space-y-2.5">
                <div className="flex flex-wrap gap-1">
                  {WEAPON_PROPS.map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      className={pill(s.weaponProp === id)}
                      onClick={() => act.setWeaponProp(id)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1">
                  <button type="button" className={pill(s.springEnabled)} onClick={() => act.toggleFlag('springEnabled')}>
                    SpringBone {s.springEnabled ? 'ON' : 'OFF'}
                  </button>
                  <button type="button" className={pill(s.showSockets)} onClick={() => act.toggleFlag('showSockets')}>
                    Sockets
                  </button>
                  <button type="button" className={pill(s.showColliders)} onClick={() => act.toggleFlag('showColliders')}>
                    Colliders
                  </button>
                </div>
              </div>
            </details>
          </>
        )}

        {/* Arena Workspace */}
        {s.workspace === 'arena' && (
          <section className="space-y-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent-signal)]">
              Arena Loadout &amp; Ragdoll
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                className={pill(s.arenaPerspective === 'first')}
                onClick={() => act.setArenaPerspective('first')}
              >
                1P [V]
              </button>
              <button
                type="button"
                className={pill(s.arenaPerspective === 'third')}
                onClick={() => act.setArenaPerspective('third')}
              >
                3P [V]
              </button>
              <button
                type="button"
                className={pill(s.ragdollActive)}
                onClick={() => act.setRagdollActive(!s.ragdollActive)}
              >
                {s.ragdollActive ? 'Stand Up [G]' : 'Ragdoll [G]'}
              </button>
              <button type="button" className={pill(false)} onClick={act.resetArenaTargets}>
                Respawn
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {ARENA_WEAPONS.map(([wid, lbl]) => (
                <button
                  key={wid}
                  type="button"
                  className={pill(s.arenaWeapon === wid)}
                  onClick={() => act.setArenaWeapon(wid)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              {ARENA_OPTICS.map(([oid, lbl]) => (
                <button
                  key={oid}
                  type="button"
                  className={pill(s.arenaOptic === oid)}
                  onClick={() => act.setArenaOptic(oid)}
                >
                  {lbl}
                </button>
              ))}
              {ARENA_MUZZLES.map(([mid, lbl]) => (
                <button
                  key={mid}
                  type="button"
                  className={pill(s.arenaMuzzle === mid)}
                  onClick={() => act.setArenaMuzzle(mid)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <label className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
              <span className="text-[var(--ink-muted)]">Impulse {s.ragdollImpulseN} N·s</span>
              <input
                type="range"
                min={10}
                max={160}
                step={5}
                value={s.ragdollImpulseN}
                onChange={(e) => act.setRagdollImpulseN(parseFloat(e.target.value))}
                className="w-32"
              />
            </label>
            <div className="text-[10px] font-mono text-[var(--ink-muted)]">{s.lastHitReport}</div>
          </section>
        )}
      </div>
    </aside>
  );
};
