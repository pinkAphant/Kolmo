import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Eye, Layers, Plus, Sparkles, Trash2, X } from 'lucide-react';
import {
  captureWeaponSideBlueprint,
  ORTHO_CAPTURE_SCOPES,
  simplifyClosedLoop,
  type OrthoBlueprintResult,
  type OrthoCaptureScope,
} from '../engine/orthoExtruder';
import { WEAPON_ARCHETYPES } from '../engine/weaponSpecs';
import { useArmoryStore, useShallow } from '../store/useArmoryStore';
import type {
  CadMaterialKey,
  CustomCadPartSpec,
  WeaponArchetypeId,
} from '../types/physicsSchema';

interface CadSketchModalProps {
  open: boolean;
  initialSpec: CustomCadPartSpec | null;
  onClose: () => void;
  onApply: (spec: CustomCadPartSpec) => void;
  onExportGlb: (spec: CustomCadPartSpec) => void;
  onClearPart: () => void;
}

const ARCHETYPE_LIST: { id: WeaponArchetypeId; label: string }[] = [
  { id: 'pistol', label: 'Pistol' },
  { id: 'revolver', label: 'Revolver' },
  { id: 'smg', label: 'SMG' },
  { id: 'shotgun', label: 'Shotgun' },
  { id: 'bolt-rifle', label: 'Bolt Rifle' },
  { id: 'rotary-gl', label: '40mm GL' },
  { id: 'rpg', label: 'Launcher' },
];

const MATERIALS: { key: CadMaterialKey; label: string }[] = [
  { key: 'slideSteel', label: 'Brushed Steel' },
  { key: 'receiverShell', label: 'Receiver 4140' },
  { key: 'darkGunmetal', label: 'Nitride Gunmetal' },
  { key: 'polymerGrip', label: 'Stippled Polymer' },
  { key: 'machinedRail', label: '7075-T6 Alloy' },
  { key: 'internalMechanism', label: 'TiN Brass' },
];

const CANVAS_W = 680;
const CANVAS_H = 460;
const CANVAS_ASPECT = CANVAS_W / CANVAS_H;

export const CadSketchModal: React.FC<CadSketchModalProps> = ({
  open,
  initialSpec,
  onClose,
  onApply,
  onExportGlb,
  onClearPart,
}) => {
  const { activeArchetypeId, loadout } = useArmoryStore(
    useShallow((s) => ({
      activeArchetypeId: s.archetypeId,
      loadout: s.loadout,
    }))
  );

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [sourceWeapon, setSourceWeapon] = useState<WeaponArchetypeId>(activeArchetypeId);
  const [captureScope, setCaptureScope] = useState<OrthoCaptureScope>('full');
  const [blueprint, setBlueprint] = useState<OrthoBlueprintResult | null>(null);
  const [showWireframe, setShowWireframe] = useState(true);

  const [name, setName] = useState(initialSpec?.name ?? 'Kolmogorov_SideExtrude');
  const [outerZY, setOuterZY] = useState<[number, number][]>(initialSpec?.outerZY ?? []);
  const [holesZY, setHolesZY] = useState<[number, number][][]>(initialSpec?.holesZY ?? []);
  const [editTarget, setEditTarget] = useState<'outer' | 'hole'>('outer');
  const [widthMm, setWidthMm] = useState(
    initialSpec ? Math.round(initialSpec.widthX * 1000) : 28
  );
  const [bevelMm, setBevelMm] = useState(
    initialSpec ? Number((initialSpec.bevel * 1000).toFixed(1)) : 1.0
  );
  const [materialKey, setMaterialKey] = useState<CadMaterialKey>(
    initialSpec?.materialKey ?? 'receiverShell'
  );
  const [mode, setMode] = useState<'standalone' | 'attach-receiver'>(
    initialSpec?.mode ?? 'standalone'
  );
  const [snapMm, setSnapMm] = useState<number>(1);
  const [draggingIdx, setDraggingIdx] = useState<{ target: 'outer' | 'hole'; idx: number } | null>(
    null
  );

  const projectLiveRig = useCallback(
    (weaponId: WeaponArchetypeId, scope: OrthoCaptureScope, overwriteContour = true) => {
      const bp = captureWeaponSideBlueprint(weaponId, loadout, scope);
      setBlueprint(bp);
      if (overwriteContour) {
        const shortName = WEAPON_ARCHETYPES[weaponId].shortName.replace(/\s+/g, '');
        const scopeTag = scope === 'full' ? 'Silhouette' : scope[0].toUpperCase() + scope.slice(1);
        setName(`${shortName}_${scopeTag}_2D`);
        setOuterZY(bp.outerZY);
        setHolesZY(bp.holesZY);
        setWidthMm(Math.max(4, Math.min(110, Math.round(bp.measuredWidthM * 1000))));
        setMaterialKey(bp.recommendedMaterial);
        setMode(scope === 'full' ? 'standalone' : 'attach-receiver');
        setEditTarget('outer');
      }
    },
    [loadout]
  );

  // Sync live weapon side-elevation whenever modal opens
  useEffect(() => {
    if (!open) return;
    setSourceWeapon(activeArchetypeId);
    if (initialSpec && initialSpec.outerZY.length >= 3) {
      projectLiveRig(activeArchetypeId, captureScope, false);
      setName(initialSpec.name);
      setOuterZY(initialSpec.outerZY);
      setHolesZY(initialSpec.holesZY);
      setWidthMm(Math.round(initialSpec.widthX * 1000));
      setBevelMm(Number((initialSpec.bevel * 1000).toFixed(1)));
      setMaterialKey(initialSpec.materialKey);
      setMode(initialSpec.mode);
    } else {
      projectLiveRig(activeArchetypeId, 'full', true);
      setCaptureScope('full');
    }
  }, [open, activeArchetypeId, initialSpec, projectLiveRig]);

  // Compute isotropic 1:1 millimeter viewport bounds framing both blueprint and edited vertices
  const viewBounds = useMemo(() => {
    let minZ = blueprint?.bounds.minZ ?? -0.14;
    let maxZ = blueprint?.bounds.maxZ ?? 0.22;
    let minY = blueprint?.bounds.minY ?? -0.13;
    let maxY = blueprint?.bounds.maxY ?? 0.09;

    for (const [z, y] of outerZY) {
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    const centerZ = 0.5 * (minZ + maxZ);
    const centerY = 0.5 * (minY + maxY);
    let spanZ = Math.max(0.12, (maxZ - minZ) * 1.24);
    let spanY = Math.max(0.09, (maxY - minY) * 1.28);

    if (spanZ / spanY > CANVAS_ASPECT) {
      spanY = spanZ / CANVAS_ASPECT;
    } else {
      spanZ = spanY * CANVAS_ASPECT;
    }

    return {
      minZ: centerZ - spanZ * 0.5,
      maxZ: centerZ + spanZ * 0.5,
      minY: centerY - spanY * 0.5,
      maxY: centerY + spanY * 0.5,
      spanZ,
      spanY,
    };
  }, [blueprint, outerZY]);

  const metersToCanvas = useCallback(
    (z: number, y: number, w: number, h: number): [number, number] => {
      const px = ((z - viewBounds.minZ) / (viewBounds.maxZ - viewBounds.minZ)) * w;
      const py = ((viewBounds.maxY - y) / (viewBounds.maxY - viewBounds.minY)) * h;
      return [px, py];
    },
    [viewBounds]
  );

  const canvasToMeters = useCallback(
    (px: number, py: number, w: number, h: number): [number, number] => {
      let z = viewBounds.minZ + (px / w) * (viewBounds.maxZ - viewBounds.minZ);
      let y = viewBounds.maxY - (py / h) * (viewBounds.maxY - viewBounds.minY);
      if (snapMm > 0) {
        const step = snapMm / 1000;
        z = Math.round(z / step) * step;
        y = Math.round(y / step) * step;
      }
      return [Number(z.toFixed(4)), Number(y.toFixed(4))];
    },
    [snapMm, viewBounds]
  );

  const buildSpec = useCallback((): CustomCadPartSpec => {
    return {
      id: `cad_${Date.now()}`,
      name: name.trim() || 'Custom_CAD_Part',
      outerZY,
      holesZY: holesZY.filter((h) => h.length >= 3),
      widthX: widthMm / 1000,
      bevel: bevelMm / 1000,
      materialKey,
      mode,
    };
  }, [name, outerZY, holesZY, widthMm, bevelMm, materialKey, mode]);

  // Render isotropic millimeter CAD grid + live -X Kolmogorov wireframe + bore/sight datums + editable polygons
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, w, h);

    const minorMm = viewBounds.spanZ > 0.65 ? 20 : 10;
    const majorMm = minorMm * 5;
    const startZMm = Math.floor((viewBounds.minZ * 1000) / minorMm) * minorMm;
    const endZMm = Math.ceil((viewBounds.maxZ * 1000) / minorMm) * minorMm;
    for (let zMm = startZMm; zMm <= endZMm; zMm += minorMm) {
      const [px] = metersToCanvas(zMm / 1000, 0, w, h);
      ctx.strokeStyle =
        zMm === 0
          ? 'rgba(56, 189, 248, 0.35)'
          : zMm % majorMm === 0
            ? 'rgba(161, 161, 170, 0.16)'
            : 'rgba(161, 161, 170, 0.05)';
      ctx.lineWidth = zMm === 0 ? 1.25 : 1;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }

    const startYMm = Math.floor((viewBounds.minY * 1000) / minorMm) * minorMm;
    const endYMm = Math.ceil((viewBounds.maxY * 1000) / minorMm) * minorMm;
    for (let yMm = startYMm; yMm <= endYMm; yMm += minorMm) {
      const [, py] = metersToCanvas(0, yMm / 1000, w, h);
      ctx.strokeStyle =
        yMm === 0
          ? 'rgba(56, 189, 248, 0.35)'
          : yMm % majorMm === 0
            ? 'rgba(161, 161, 170, 0.16)'
            : 'rgba(161, 161, 170, 0.05)';
      ctx.lineWidth = yMm === 0 ? 1.25 : 1;
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
      ctx.stroke();
    }

    // 1. Live -X Side-Elevation Technical Wireframe Projection from 3D Kolmogorov Rig
    if (showWireframe && blueprint && blueprint.wireframeSegmentsZY.length > 0) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [z0, y0, z1, y1] of blueprint.wireframeSegmentsZY) {
        const [x0, py0] = metersToCanvas(z0, y0, w, h);
        const [x1, py1] = metersToCanvas(z1, y1, w, h);
        ctx.moveTo(x0, py0);
        ctx.lineTo(x1, py1);
      }
      ctx.stroke();
    }

    // 2. Bore Axis & Sight Optical Datum Lines (height-over-bore reference)
    if (blueprint?.boreAxisY !== null && blueprint?.boreAxisY !== undefined) {
      const [, borePy] = metersToCanvas(0, blueprint.boreAxisY, w, h);
      ctx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(0, borePy);
      ctx.lineTo(w, borePy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(74, 222, 128, 0.85)';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`Bore Y ${(blueprint.boreAxisY * 1000).toFixed(1)}mm`, 10, borePy - 4);
    }

    if (blueprint?.sightAxisY !== null && blueprint?.sightAxisY !== undefined) {
      const [, sightPy] = metersToCanvas(0, blueprint.sightAxisY, w, h);
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, sightPy);
      ctx.lineTo(w, sightPy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(251, 113, 133, 0.85)';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`Sight Y ${(blueprint.sightAxisY * 1000).toFixed(1)}mm`, 10, sightPy - 4);
    }

    // 3. Outer Editable Extrusion Contour
    if (outerZY.length >= 2) {
      ctx.beginPath();
      outerZY.forEach(([z, y], idx) => {
        const [px, py] = metersToCanvas(z, y, w, h);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (outerZY.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.fill();
      }
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // 4. Interior Boolean Cutout Contours
    holesZY.forEach((hole, hIdx) => {
      if (hole.length < 2) return;
      ctx.beginPath();
      hole.forEach(([z, y], idx) => {
        const [px, py] = metersToCanvas(z, y, w, h);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (hole.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = 'rgba(9, 9, 11, 0.86)';
        ctx.fill();
      }
      ctx.strokeStyle = hIdx === 0 ? '#f59e0b' : '#fbbf24';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    // 5. Control Vertices
    const drawNodes = (pts: [number, number][], color: string, isActiveTarget: boolean) => {
      pts.forEach(([z, y], idx) => {
        const [px, py] = metersToCanvas(z, y, w, h);
        ctx.beginPath();
        ctx.arc(px, py, isActiveTarget ? 4.8 : 3.4, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#090d14';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        if (isActiveTarget && pts.length <= 28) {
          ctx.fillStyle = '#e4e4e7';
          ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(`${idx}`, px + 6, py - 4);
        }
      });
    };

    drawNodes(outerZY, '#38bdf8', editTarget === 'outer');
    drawNodes(holesZY[0] ?? [], '#f59e0b', editTarget === 'hole');

    // Scale legend
    const spanZMm = Math.round((blueprint ? blueprint.bounds.maxZ - blueprint.bounds.minZ : viewBounds.spanZ) * 1000);
    const spanYMm = Math.round((blueprint ? blueprint.bounds.maxY - blueprint.bounds.minY : viewBounds.spanY) * 1000);
    ctx.fillStyle = 'rgba(161, 161, 170, 0.82)';
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`-X Side View · ${spanZMm}×${spanYMm}mm · Grid ${minorMm}mm`, w - 285, 18);
    ctx.fillText('Muzzle +Z ->', w - 92, h - 10);
  }, [open, outerZY, holesZY, editTarget, showWireframe, blueprint, viewBounds, metersToCanvas]);

  const getPointerCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = e.currentTarget.width / rect.width;
    const scaleY = e.currentTarget.height / rect.height;
    return [(e.clientX - rect.left) * scaleX, (e.clientY - rect.top) * scaleY] as const;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const [px, py] = getPointerCoords(e);
    const activePts = editTarget === 'outer' ? outerZY : (holesZY[0] ?? []);

    for (let i = 0; i < activePts.length; i++) {
      const [vx, vy] = metersToCanvas(activePts[i][0], activePts[i][1], canvas.width, canvas.height);
      if (Math.hypot(px - vx, py - vy) <= 11) {
        if (e.button === 2 || e.altKey) {
          const next = activePts.filter((_, k) => k !== i);
          if (editTarget === 'outer') setOuterZY(next);
          else setHolesZY(next.length > 0 ? [next, ...holesZY.slice(1)] : holesZY.slice(1));
          return;
        }
        setDraggingIdx({ target: editTarget, idx: i });
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    if (e.button === 2) return;

    const pt = canvasToMeters(px, py, canvas.width, canvas.height);
    if (editTarget === 'outer') {
      setOuterZY((prev) => [...prev, pt]);
    } else {
      setHolesZY((prev) => [[...(prev[0] ?? []), pt], ...prev.slice(1)]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingIdx || !canvasRef.current) return;
    const [px, py] = getPointerCoords(e);
    const pt = canvasToMeters(px, py, canvasRef.current.width, canvasRef.current.height);
    if (draggingIdx.target === 'outer') {
      setOuterZY((prev) => prev.map((v, i) => (i === draggingIdx.idx ? pt : v)));
    } else {
      setHolesZY((prev) => [
        (prev[0] ?? []).map((v, i) => (i === draggingIdx.idx ? pt : v)),
        ...prev.slice(1),
      ]);
    }
  };

  const handlePointerUp = () => {
    setDraggingIdx(null);
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="cad-dialog-title"
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="studio-dialog w-[min(62rem,calc(100vw-1.5rem))] max-h-[92dvh] overflow-hidden"
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.08]">
        <div className="flex items-baseline gap-3">
          <h1 id="cad-dialog-title" className="text-sm font-semibold text-zinc-100">
            Side-Elevation 2D Extruder
          </h1>
          <span className="text-[11px] font-mono text-zinc-400 hidden sm:inline">
            Projected from live 3D armory · Drag or click vertices · Alt-click to delete
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Side-Elevation 2D Extruder"
          className="p-1.5 text-zinc-400 hover:text-white bg-[var(--surface-1)] hover:bg-zinc-800 border border-white/[0.08] rounded-md cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_290px] gap-0 flex-1 overflow-auto pf-scroll">
        <div className="p-3 bg-[var(--surface-0)] flex flex-col gap-2 border-b lg:border-b-0 lg:border-r border-white/[0.08]">
          {/* Reverse-projection weapon & sub-assembly selector */}
          <div className="flex flex-wrap items-center gap-1 pb-1 border-b border-white/[0.06]">
            {ARCHETYPE_LIST.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => {
                  setSourceWeapon(w.id);
                  projectLiveRig(w.id, captureScope, true);
                }}
                className={`px-2 py-1 text-[11px] font-medium rounded border cursor-pointer whitespace-nowrap ${
                  sourceWeapon === w.id
                    ? 'bg-zinc-100 border-zinc-100 text-zinc-950 font-semibold'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {ORTHO_CAPTURE_SCOPES.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => {
                    setCaptureScope(sc.id);
                    projectLiveRig(sourceWeapon, sc.id, true);
                  }}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer whitespace-nowrap ${
                    captureScope === sc.id
                      ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {sc.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowWireframe((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer ${
                  showWireframe
                    ? 'bg-zinc-800 border-zinc-500 text-zinc-100'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                }`}
              >
                <Eye className="w-3 h-3" />
                Blueprint
              </button>
              <button
                type="button"
                onClick={() => {
                  if (outerZY.length > 5) {
                    setOuterZY((prev) => simplifyClosedLoop(prev, viewBounds.spanZ * 0.012, 18));
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                Simplify
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEditTarget('outer')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border cursor-pointer tabular-nums ${
                  editTarget === 'outer'
                    ? 'bg-zinc-100 border-zinc-100 text-zinc-950 font-semibold'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                }`}
              >
                Outer ({outerZY.length})
              </button>
              <button
                type="button"
                onClick={() => setEditTarget('hole')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border cursor-pointer tabular-nums ${
                  editTarget === 'hole'
                    ? 'bg-amber-400 border-amber-400 text-zinc-950 font-semibold'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                }`}
              >
                Cutout ({(holesZY[0] ?? []).length})
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-mono text-zinc-400">Snap</span>
              {[0, 1, 2, 5].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSnapMm(s)}
                  className={`px-1.5 py-0.5 text-[11px] font-mono rounded border cursor-pointer tabular-nums ${
                    snapMm === s
                      ? 'bg-zinc-800 border-zinc-500 text-zinc-100'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {s === 0 ? 'Off' : `${s}mm`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  if (editTarget === 'outer') setOuterZY([]);
                  else setHolesZY([]);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Clear
              </button>
            </div>
          </div>

          <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            data-testid="ortho-extruder-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onContextMenu={(e) => e.preventDefault()}
            className="w-full h-auto rounded-md border border-zinc-800 cursor-crosshair touch-none"
          />
        </div>

        <div className="p-3.5 flex flex-col gap-3 bg-[var(--surface-0)]">
          <div className="flex items-center justify-between text-[11px] text-zinc-400 border-b border-white/[0.06] pb-2">
            <span>Captured 3D Source</span>
            <span className="font-mono text-zinc-200 tabular-nums">
              {blueprint ? `${blueprint.sourceTriCount} tris` : 'Live'}
            </span>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-zinc-400">Part Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono bg-zinc-900 border border-zinc-800 rounded-md text-zinc-100 focus:outline-none focus:border-zinc-500"
            />
          </label>

          <label className="flex flex-col gap-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-zinc-400">Extrude Width (X)</span>
              <span className="font-mono text-zinc-200 tabular-nums">{widthMm} mm</span>
            </div>
            <input
              type="range"
              min={4}
              max={110}
              step={1}
              value={widthMm}
              onChange={(e) => setWidthMm(parseInt(e.target.value, 10))}
              className="pf-slider w-full"
            />
          </label>

          <label className="flex flex-col gap-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-zinc-400">Edge Chamfer</span>
              <span className="font-mono text-zinc-200 tabular-nums">{bevelMm.toFixed(1)} mm</span>
            </div>
            <input
              type="range"
              min={0}
              max={4}
              step={0.2}
              value={bevelMm}
              onChange={(e) => setBevelMm(parseFloat(e.target.value))}
              className="pf-slider w-full"
            />
          </label>

          <div>
            <div className="text-[11px] text-zinc-400 mb-1.5">Material</div>
            <div className="grid grid-cols-2 gap-1.5">
              {MATERIALS.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setMaterialKey(m.key)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md border cursor-pointer whitespace-nowrap ${
                    materialKey === m.key
                      ? 'bg-zinc-100 border-zinc-100 text-zinc-950 font-semibold'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-zinc-400 mb-1.5">3D Placement</div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setMode('standalone')}
                className={`px-2 py-1.5 text-xs font-medium rounded-md border cursor-pointer whitespace-nowrap ${
                  mode === 'standalone'
                    ? 'bg-zinc-100 border-zinc-100 text-zinc-950 font-semibold'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                }`}
              >
                Standalone
              </button>
              <button
                type="button"
                onClick={() => setMode('attach-receiver')}
                className={`px-2 py-1.5 text-xs font-medium rounded-md border cursor-pointer whitespace-nowrap ${
                  mode === 'attach-receiver'
                    ? 'bg-zinc-100 border-zinc-100 text-zinc-950 font-semibold'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                }`}
              >
                Attach to Rig
              </button>
            </div>
          </div>

          <div className="mt-auto pt-3 border-t border-zinc-800 flex flex-col gap-2">
            <button
              type="button"
              disabled={outerZY.length < 3}
              onClick={() => {
                onApply(buildSpec());
                onClose();
              }}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-950 rounded-md cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Extrude into 3D
            </button>

            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={outerZY.length < 3}
                onClick={() => onExportGlb(buildSpec())}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 text-zinc-200 border border-zinc-800 rounded-md cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Export .glb
              </button>
              {initialSpec && (
                <button
                  type="button"
                  onClick={() => {
                    onClearPart();
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-zinc-900 hover:bg-rose-950 text-rose-300 border border-zinc-800 rounded-md cursor-pointer whitespace-nowrap"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
};
