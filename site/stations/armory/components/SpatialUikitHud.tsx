import React, { useEffect, useState } from 'react';
import * as THREE from 'three';
import { Html } from '@react-three/drei';
import { getSightZeroPresets } from '../engine/ballistics';
import { IMPORTED_ROLE_SPECS } from '../engine/weaponSpecs';
import {
  AmmoCrafterSpec,
  AmmoPayloadId,
  AmmoVariantId,
  FinishPresetId,
  GizmoTransformMode,
  GripStyleId,
  ImportedPartTag,
  ImportedRoleId,
  InspectablePartMeta,
  MagazineVariantId,
  ModularLoadout,
  MovablePartId,
  MuzzleAttachmentId,
  OpticAttachmentId,
  PhysicsTuning,
  PistolChassisId,
  RevolverChassisId,
  RifleChassisId,
  ScopeZoomLevel,
  ShotgunLoadId,
  SmgChassisId,
  ThermalPaletteId,
  UnderbarrelAttachmentId,
  WeaponArchetypeId,
} from '../types/physicsSchema';

let lastUiEventMs = 0;
let uiHoverDepth = 0;
let gizmoNameEl: HTMLSpanElement | null = null;
let gizmoValEl: HTMLSpanElement | null = null;
let latestGizmoName = '';
let latestGizmoVal = 'X +0.0  Y +0.0  Z +0.0 mm';

export function markSpatialUiInteraction(): void {
  lastUiEventMs = performance.now();
}

export function isSpatialUiPointerActive(): boolean {
  return uiHoverDepth > 0 || performance.now() - lastUiEventMs < 160;
}

export const MOVABLE_PART_LABELS: Record<MovablePartId, string> = {
  Trigger_Revolute: 'Trigger',
  Standard_GripAssembly: 'Pistol Grip',
  OpticMount: 'Optic Mount',
  Slide_Blowback: 'Slide / Cylinder',
  Pump_Action: 'Pump Forend',
  Chamber_Breech: 'Chamber / Crane',
  Magazine_Well: 'Magazine',
  MuzzleMount: 'Muzzle Device',
  UnderbarrelMount: 'Underbarrel',
  CustomCadPart: 'Custom CAD',
};

function fmtSignedMm(meters: number): string {
  const mm = meters * 1000;
  return `${mm >= -0.04 ? '+' : ''}${mm.toFixed(1)}`;
}

export function setGizmoLiveReadout(
  partId: MovablePartId,
  mode: GizmoTransformMode,
  vx: number,
  vy: number,
  vz: number,
  _camDist?: number
): void {
  latestGizmoName = MOVABLE_PART_LABELS[partId] ?? partId;
  latestGizmoVal =
    mode === 'scale'
      ? `X ${Math.round(vx * 100)}%  Y ${Math.round(vy * 100)}%  Z ${Math.round(vz * 100)}%`
      : `X ${fmtSignedMm(vx)}  Y ${fmtSignedMm(vy)}  Z ${fmtSignedMm(vz)} mm`;
  if (gizmoNameEl && gizmoNameEl.textContent !== latestGizmoName) gizmoNameEl.textContent = latestGizmoName;
  if (gizmoValEl && gizmoValEl.textContent !== latestGizmoVal) gizmoValEl.textContent = latestGizmoVal;
}

const shieldProps = {
  onPointerEnter: () => { uiHoverDepth++; markSpatialUiInteraction(); },
  onPointerLeave: () => { uiHoverDepth = Math.max(0, uiHoverDepth - 1); markSpatialUiInteraction(); },
  onPointerDown: (e: React.PointerEvent) => { e.stopPropagation(); markSpatialUiInteraction(); },
  onClick: (e: React.MouseEvent) => { e.stopPropagation(); markSpatialUiInteraction(); },
};

const pillCls = (active = false, disabled = false) =>
  `px-2 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap transition-colors ${
    disabled
      ? 'opacity-35 border-white/[0.08] bg-zinc-900 text-zinc-500 cursor-default'
      : active
        ? 'bg-zinc-800 border-zinc-400 text-zinc-50 font-semibold cursor-pointer'
        : 'bg-[var(--surface-1)] border-white/[0.08] text-zinc-300 hover:bg-zinc-800 hover:border-zinc-600 cursor-pointer'
  }`;

export const SpatialGizmoHud: React.FC<{
  groupRef: React.RefObject<THREE.Group | null>;
  gizmoMode: GizmoTransformMode;
  canUndo: boolean;
  onChangeMode: (mode: GizmoTransformMode) => void;
  onUndo: () => void;
  onReset: () => void;
  onDone: () => void;
}> = ({ groupRef, gizmoMode, canUndo, onChangeMode, onUndo, onReset, onDone }) => (
  <group ref={groupRef}>
    <Html center zIndexRange={[18, 0]}>
      <div
        {...shieldProps}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[var(--surface-0)]/95 border border-white/[0.12] select-none pointer-events-auto"
      >
        <div className="flex flex-col pr-1 leading-tight">
          <span ref={(el) => { gizmoNameEl = el; if (el) el.textContent = latestGizmoName; }} className="text-[9px] font-semibold text-zinc-400" />
          <span ref={(el) => { gizmoValEl = el; if (el) el.textContent = latestGizmoVal; }} className="text-[10px] font-mono text-zinc-100 whitespace-nowrap" />
        </div>
        <button type="button" className={pillCls(gizmoMode === 'translate')} onClick={() => onChangeMode('translate')}>Move</button>
        <button type="button" className={pillCls(gizmoMode === 'scale')} onClick={() => onChangeMode('scale')}>Resize</button>
        <button type="button" disabled={!canUndo} className={pillCls(false, !canUndo)} onClick={onUndo}>Undo</button>
        <button type="button" className={pillCls(false)} onClick={onReset}>Reset</button>
        <button type="button" className={pillCls(true)} onClick={onDone}>Done</button>
      </div>
    </Html>
  </group>
);

export interface SpatialPartMenuCardProps {
  anchorPos: [number, number, number];
  meta: InspectablePartMeta;
  archetypeId: WeaponArchetypeId;
  loadout: ModularLoadout;
  ammoSpec: AmmoCrafterSpec;
  tuning: PhysicsTuning;
  railSlotCount: number;
  moveGizmoEnabled: boolean;
  gizmoMode: GizmoTransformMode;
  selectedPart: MovablePartId | null;
  importedTag?: ImportedPartTag | null;
  ghostOtherSegments: boolean;
  untaggedCount: number;
  onClose: () => void;
  onUpdateLoadout: (patch: Partial<ModularLoadout>) => void;
  onUpdateAmmoSpec: (patch: Partial<AmmoCrafterSpec>) => void;
  onUpdateTuning: (patch: Partial<PhysicsTuning>) => void;
  onActuateMechanism: (meta: InspectablePartMeta) => void;
  onSelectPartGizmo: (partId: MovablePartId, mode: GizmoTransformMode) => void;
  onAssignImportedRole: (segmentId: string, role: ImportedRoleId) => void;
  onToggleGhostSegments: () => void;
  onJumpNextUntagged: () => void;
}

const UNDERBARREL_OPTS: [UnderbarrelAttachmentId, string][] = [['none', 'Clean'], ['laser-lam', 'Laser'], ['angled-grip', 'Angled'], ['vertical-grip', 'Stubby']];
const OPTIC_OPTS: [OpticAttachmentId, string][] = [['iron', 'Irons'], ['red-dot', 'Red Dot'], ['holographic', 'Holo'], ['zoom-scope', 'Scope 2-20x'], ['thermal-ir', 'Thermal IR']];
const ZOOM_OPTS: [ScopeZoomLevel, string][] = [[2, '2x'], [4, '4x'], [8, '8x'], [16, '16x'], [20, '20x']];
const THERMAL_OPTS: [ThermalPaletteId, string][] = [['ironbow', 'Ironbow'], ['white-hot', 'White-Hot'], ['nv-green', 'NV Green']];
const AMMO_VARIANT_OPTS: [AmmoVariantId, string][] = [['ball', 'Ball'], ['tracer', 'Tracer'], ['incendiary', 'Incen']];
const SHOTGUN_LOAD_OPTS: [ShotgunLoadId, string][] = [['slug', 'Slug'], ['buckshot', 'Buck']];
const MUZZLE_OPTS: [MuzzleAttachmentId, string][] = [['standard', 'Crown'], ['compensator', 'Comp'], ['suppressor', 'Suppressor'], ['tri-lug', 'Tri-Lug']];
const GRIP_OPTS: [GripStyleId, string][] = [['ergo-stippled', 'Stippled'], ['palm-swell', 'Palm Swell'], ['flared-comp', 'Flared']];
const MAG_OPTS: [MagazineVariantId, string][] = [['standard', 'Stick'], ['extended', 'Extended'], ['drum', '50rd Drum']];
const RIFLE_MAG_OPTS: [MagazineVariantId, string][] = [['standard', '5rd Flush'], ['extended', '8rd Ext']];
const FINISH_OPTS: [FinishPresetId, string][] = [['parkerized', 'Parkerized'], ['stainless', 'Stainless'], ['blackout', 'Blackout'], ['fde-tan', 'FDE Tan']];
const PISTOL_OPTS: [PistolChassisId, string][] = [['service-9', 'Service'], ['subcompact-snub', 'Compact'], ['heavy-handcannon', 'Heavy']];
const REVOLVER_OPTS: [RevolverChassisId, string][] = [['snub-nose', '6-Cyl Snub'], ['magnum-long', '8-Cyl Long']];
const SMG_OPTS: [SmgChassisId, string][] = [['mp5-roller', 'Roller SMG'], ['mac-ingram', 'Machine Pistol'], ['thompson-1928', 'Drum SMG']];
const RIFLE_OPTS: [RifleChassisId, string][] = [['field-walnut', 'Field Walnut'], ['precision-marksman', 'Marksman']];
const AMMO_OPTS: [AmmoPayloadId, string][] = [['parabellum-9mm', '9mm'], ['acp-45', '.45 ACP'], ['magnum-44', '.44 Mag'], ['spire-556', '5.56mm'], ['rifle-762', '7.62mm'], ['hull-12ga', '12ga Shell'], ['grenade-40mm', '40mm Round'], ['warhead-85mm', '85mm Rocket']];

export const SpatialPartMenuCard: React.FC<SpatialPartMenuCardProps> = ({
  anchorPos, meta, archetypeId, loadout, ammoSpec, tuning, railSlotCount, moveGizmoEnabled, gizmoMode, selectedPart,
  importedTag, ghostOtherSegments, untaggedCount, onClose, onUpdateLoadout, onUpdateAmmoSpec, onUpdateTuning,
  onActuateMechanism, onSelectPartGizmo, onAssignImportedRole, onToggleGhostSegments, onJumpNextUntagged,
}) => {
  const [rolePage, setRolePage] = useState(0);
  useEffect(() => setRolePage(0), [meta.partKey]);
  useEffect(() => () => { uiHoverDepth = 0; }, []);

  const maxSlot = Math.max(0, Math.floor((railSlotCount - 1) / 2));
  const activeFinish = loadout.finish ?? 'parkerized';
  const isPartSelected = Boolean(meta.movablePartId) && moveGizmoEnabled && selectedPart === meta.movablePartId;

  const actions: { key: string; label: string; active: boolean; onSelect: () => void }[] = [];
  const add = (key: string, label: string, active: boolean, onSelect: () => void) => actions.push({ key, label, active, onSelect });
  const pushOpts = <K extends string>(opts: [K, string][], cur: K, pick: (id: K) => void) =>
    opts.forEach(([id, label]) => add(id, label, cur === id, () => pick(id)));

  if (meta.mountKind === 'bottom-rail') {
    pushOpts(UNDERBARREL_OPTS, loadout.underbarrel, (underbarrel) =>
      onUpdateLoadout({ underbarrel, ...(underbarrel === 'laser-lam' ? { laserActive: true } : {}) })
    );
    if (loadout.underbarrel === 'laser-lam') {
      const beamOn = loadout.laserActive !== false;
      add('laser-beam', beamOn ? 'Beam On' : 'Beam Off', beamOn, () => onUpdateLoadout({ laserActive: !beamOn }));
    }
  } else if (meta.mountKind === 'top-rail') {
    pushOpts(OPTIC_OPTS, loadout.optic, (optic) => onUpdateLoadout({ optic }));
    if (loadout.optic === 'zoom-scope') {
      ZOOM_OPTS.forEach(([z, lbl]) => add(`zoom-${z}`, lbl, (loadout.scopeZoom ?? 8) === z, () => onUpdateLoadout({ scopeZoom: z })));
    } else if (loadout.optic === 'thermal-ir') {
      pushOpts(THERMAL_OPTS, loadout.thermalPalette ?? 'ironbow', (thermalPalette) => onUpdateLoadout({ thermalPalette }));
    } else if (loadout.optic !== 'iron' && maxSlot > 0) {
      const s = loadout.opticRailSlot;
      add('slot-prev', 'Slot -', false, () => onUpdateLoadout({ opticRailSlot: Math.max(-maxSlot, s - 1) }));
      add('slot-next', 'Slot +', false, () => onUpdateLoadout({ opticRailSlot: Math.min(maxSlot, s + 1) }));
    }
    const zeroPresets = getSightZeroPresets(loadout.optic);
    const curZero = loadout.zeroDistanceM ?? zeroPresets[0];
    zeroPresets.forEach((zd) => add(`zero-${zd}`, `Zero ${zd}m`, curZero === zd, () => onUpdateLoadout({ zeroDistanceM: zd })));
  } else if (meta.mountKind === 'muzzle') {
    if (archetypeId !== 'rpg' && archetypeId !== 'rotary-gl') pushOpts(MUZZLE_OPTS, loadout.muzzle, (muzzle) => onUpdateLoadout({ muzzle }));
    else pushOpts(FINISH_OPTS.slice(0, 2), activeFinish, (finish) => onUpdateLoadout({ finish }));
  } else if (meta.mountKind === 'grip') {
    pushOpts(GRIP_OPTS, loadout.gripStyle, (gripStyle) => onUpdateLoadout({ gripStyle }));
    [9, 11, 14, 17].forEach((deg) =>
      add(`rake-${deg}`, `${deg}°`, Math.abs(loadout.gripRakeDeg - deg) < 0.6, () => onUpdateLoadout({ gripRakeDeg: deg }))
    );
  } else if (meta.mountKind === 'magazine') {
    if (archetypeId === 'pistol' || archetypeId === 'smg') pushOpts(MAG_OPTS, loadout.magazine, (magazine) => onUpdateLoadout({ magazine }));
    else if (archetypeId === 'bolt-rifle') pushOpts(RIFLE_MAG_OPTS, loadout.magazine === 'extended' ? 'extended' : 'standard', (magazine) => onUpdateLoadout({ magazine }));
    else if (archetypeId === 'shotgun') pushOpts(SHOTGUN_LOAD_OPTS, loadout.shotgunLoad ?? 'slug', (shotgunLoad) => onUpdateLoadout({ shotgunLoad }));
    pushOpts(AMMO_VARIANT_OPTS, loadout.ammoType ?? 'tracer', (ammoType) => onUpdateLoadout({ ammoType }));
    add('reload-act', archetypeId === 'rpg' ? 'Load' : 'Reload', false, () => onActuateMechanism(meta));
  } else if (meta.mountKind === 'body') {
    pushOpts(FINISH_OPTS, activeFinish, (finish) => onUpdateLoadout({ finish }));
    if (archetypeId === 'pistol') pushOpts(PISTOL_OPTS, loadout.pistolChassis ?? 'service-9', (pistolChassis) => onUpdateLoadout({ pistolChassis }));
    else if (archetypeId === 'revolver') {
      pushOpts(REVOLVER_OPTS, loadout.revolverChassis ?? 'magnum-long', (revolverChassis) =>
        onUpdateLoadout({ revolverChassis, ...(revolverChassis === 'snub-nose' ? { optic: 'iron', underbarrel: 'none' } : {}) })
      );
    } else if (archetypeId === 'smg') {
      pushOpts(SMG_OPTS, loadout.smgChassis ?? 'mp5-roller', (smgChassis) =>
        onUpdateLoadout({ smgChassis, ...(smgChassis === 'thompson-1928' ? { magazine: 'drum', muzzle: 'compensator' } : smgChassis === 'mp5-roller' ? { muzzle: 'suppressor' } : {}) })
      );
    } else if (archetypeId === 'bolt-rifle') {
      pushOpts(RIFLE_OPTS, loadout.rifleChassis ?? 'field-walnut', (rifleChassis) => onUpdateLoadout({ rifleChassis }));
    }
    add('xray-toggle', 'X-Ray', tuning.xrayReceiver, () => onUpdateTuning({ xrayReceiver: !tuning.xrayReceiver }));
  } else if (meta.mountKind === 'mechanism') {
    const actLabel =
      meta.movablePartId === 'Trigger_Revolute' ? 'Fire' :
      archetypeId === 'bolt-rifle' ? 'Cycle Bolt' :
      archetypeId === 'revolver' || archetypeId === 'rotary-gl' ? (meta.movablePartId === 'Chamber_Breech' ? 'Swing Crane' : 'Index Cyl') : 'Cycle';
    add('actuate', actLabel, false, () => onActuateMechanism(meta));
    if (archetypeId === 'revolver' || archetypeId === 'rotary-gl') {
      add('rev-reload', 'Reload', false, () => onActuateMechanism({ ...meta, movablePartId: 'Magazine_Well', mountKind: 'magazine' }));
    }
    add('xray-mech', 'X-Ray', tuning.xrayReceiver, () => onUpdateTuning({ xrayReceiver: !tuning.xrayReceiver }));
  } else if (meta.mountKind === 'ammo-part') {
    pushOpts(AMMO_OPTS, ammoSpec.payload, (payload) => onUpdateAmmoSpec({ payload }));
    add('sides-dec', `${ammoSpec.radialSides}g −`, false, () => onUpdateAmmoSpec({ radialSides: Math.max(4, ammoSpec.radialSides - 1) }));
    add('sides-inc', `${ammoSpec.radialSides}g +`, false, () => onUpdateAmmoSpec({ radialSides: Math.min(20, ammoSpec.radialSides + 1) }));
  } else if (meta.mountKind === 'imported-segment' && importedTag) {
    IMPORTED_ROLE_SPECS.slice(rolePage * 6, rolePage * 6 + 6).forEach((spec) =>
      add(spec.id, spec.shortLabel, importedTag.role === spec.id, () => onAssignImportedRole(importedTag.segmentId, spec.id))
    );
    add('role-page', `Roles ${rolePage + 1}/2`, false, () => setRolePage((p) => (p + 1) % 2));
    add('ghost-others', 'Ghost', ghostOtherSegments, onToggleGhostSegments);
    if (untaggedCount > 0) add('next-untagged', `Next (${untaggedCount})`, false, onJumpNextUntagged);
  }

  if (meta.movablePartId) {
    const pid = meta.movablePartId;
    add('gizmo-move', 'Move', isPartSelected && gizmoMode === 'translate', () => onSelectPartGizmo(pid, 'translate'));
    add('gizmo-scale', 'Resize', isPartSelected && gizmoMode === 'scale', () => onSelectPartGizmo(pid, 'scale'));
  }

  const titleText = meta.mountKind === 'imported-segment' && importedTag ? importedTag.customName || importedTag.originalName : meta.displayName;

  return (
    <group position={anchorPos}>
      <Html center zIndexRange={[19, 0]}>
        <div
          {...shieldProps}
          className="w-64 max-w-[82vw] flex flex-col gap-1.5 px-2.5 py-2 rounded-md bg-[var(--surface-0)]/95 border border-white/[0.12] select-none pointer-events-auto"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-zinc-100 truncate">{titleText}</span>
            <button type="button" onClick={onClose} className="px-1.5 py-0.5 rounded text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer">×</button>
          </div>
          <div className="flex flex-wrap gap-1">
            {actions.map((a) => (
              <button key={a.key} type="button" className={pillCls(a.active)} onClick={a.onSelect}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      </Html>
    </group>
  );
};
