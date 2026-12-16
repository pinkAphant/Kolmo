import { useMemo, useState } from 'react';
import * as THREE from 'three';
import { Canvas } from '@react-three/fiber';
import { Center, OrbitControls } from '@react-three/drei';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  CHARACTER_MAX_HEIGHT_M,
  CHARACTER_MIN_HEIGHT_M,
  isValidCharacterHeightM,
  type AssetGateKind,
  rotatedGateSize,
  type AssetGateSizeAxis,
  type AssetGateTransform,
  type GateAsset,
} from '../engine/assetGate';
import { SceneLighting } from './SceneLighting';

const KIND_LABELS: Record<AssetGateKind, string> = {
  character: 'Character',
  clothing: 'Clothing / wearable',
  handheld: 'Handheld / weapon',
  vehicle: 'Vehicle',
  building: 'Building piece',
  prop: 'Scene prop',
};

export function AssetGateModal({
  asset,
  queueLength,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  readonly asset: GateAsset;
  readonly queueLength: number;
  readonly busy: boolean;
  readonly error?: string;
  readonly onCancel: () => void;
  readonly onConfirm: (config: AssetGateTransform) => void;
}) {
  const [rotation, setRotation] = useState(() => new THREE.Euler());
  const [sizeAxis, setSizeAxis] = useState<AssetGateSizeAxis>('y');
  const [kind, setKind] = useState<AssetGateKind>(asset.suggestedKind);
  const [targetDimensionM, setTargetDimensionM] = useState(() => {
    const rawH = Number(asset.bounds.heightM.toFixed(2)) || 1.7;
    return asset.suggestedKind === 'character'
      ? THREE.MathUtils.clamp(rawH, CHARACTER_MIN_HEIGHT_M, CHARACTER_MAX_HEIGHT_M)
      : rawH;
  });
  const rotatedSize = useMemo(() => rotatedGateSize(asset.scene, rotation), [asset, rotation]);
  const scaledHeight = rotatedSize.y * targetDimensionM / rotatedSize[sizeAxis];
  const characterHeightInvalid = kind === 'character' && !isValidCharacterHeightM(scaledHeight);
  const preview = useMemo(() => {
    const clone = cloneSkeleton(asset.scene);
    const box = new THREE.Box3().setFromObject(clone);
    const size = box.getSize(new THREE.Vector3());
    clone.scale.setScalar(1.8 / Math.max(size.x, size.y, size.z, 0.001));
    return clone;
  }, [asset]);

  const rotate = (axis: 'x' | 'y' | 'z', degrees: number) => {
    const next = rotation.clone();
    next[axis] += THREE.MathUtils.degToRad(degrees);
    setRotation(next);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={`Import ${asset.fileName}`}>
      <div className="w-full max-w-5xl h-[min(720px,92vh)] bg-[var(--surface-dock)] border border-[var(--border-hairline)] rounded-lg overflow-hidden flex flex-col">
        <header className="h-12 px-4 flex items-center justify-between border-b border-[var(--border-hairline)]">
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">{asset.fileName}</div>
            <div className="text-[10px] text-[var(--ink-muted)]">Asset {queueLength > 1 ? `1 of ${queueLength}` : 'review'} · {asset.bounds.triangleCount.toLocaleString()} triangles</div>
          </div>
          <button type="button" onClick={onCancel} className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] px-2 cursor-pointer">✕</button>
        </header>

        <div className="flex-1 min-h-0 flex">
          <section className="w-72 shrink-0 p-4 space-y-5 overflow-y-auto border-r border-[var(--border-hairline)]">
            <label className="block space-y-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">Asset type</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as AssetGateKind)} className="w-full px-2 py-2 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)]">
                {Object.entries(KIND_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">Orient · +Y up / +Z forward</div>
              {(['x', 'y', 'z'] as const).map((axis) => (
                <div key={axis} className="flex items-center gap-2">
                  <span className="w-8 font-mono uppercase">{axis}</span>
                  <button type="button" onClick={() => rotate(axis, -90)} className="flex-1 px-2 py-1.5 rounded bg-[var(--surface-control)] cursor-pointer">−90°</button>
                  <button type="button" onClick={() => rotate(axis, 90)} className="flex-1 px-2 py-1.5 rounded bg-[var(--surface-control)] cursor-pointer">+90°</button>
                </div>
              ))}
              <button type="button" onClick={() => setRotation(new THREE.Euler())} className="w-full px-2 py-1.5 text-[11px] text-[var(--ink-muted)] cursor-pointer">Reset rotation</button>
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">SI size</div>
              <div className="flex gap-1">
                {(['x', 'y', 'z'] as const).map((axis) => (
                  <button
                    key={axis}
                    type="button"
                    onClick={() => {
                      setSizeAxis(axis);
                      const span = rotatedSize[axis];
                      setTargetDimensionM(Number(span.toFixed(2)) || 1);
                    }}
                    className={`flex-1 py-1 rounded uppercase cursor-pointer ${sizeAxis === axis ? 'bg-[var(--accent-gizmo)] text-black' : 'bg-[var(--surface-control)]'}`}
                  >
                    {axis}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2 font-mono text-[11px]">
                <span className="text-[var(--ink-muted)]">Meters</span>
                <input
                  type="number"
                  min={kind === 'character' && sizeAxis === 'y' ? CHARACTER_MIN_HEIGHT_M : 0.01}
                  max={kind === 'character' && sizeAxis === 'y' ? CHARACTER_MAX_HEIGHT_M : undefined}
                  step={0.05}
                  value={targetDimensionM}
                  onChange={(e) => setTargetDimensionM(Number(e.target.value))}
                  className="flex-1 min-w-0 px-2 py-1.5 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)]"
                />
              </label>
              {kind === 'character' && (
                <div className={`text-[10px] ${characterHeightInvalid ? 'text-rose-400' : 'text-[var(--ink-muted)]'}`}>
                  Character SI height gate: {CHARACTER_MIN_HEIGHT_M.toFixed(2)} m – {CHARACTER_MAX_HEIGHT_M.toFixed(2)} m
                </div>
              )}
              <div className="text-[10px] text-[var(--ink-muted)]">
                Raw {asset.bounds.widthM.toFixed(2)} × {asset.bounds.heightM.toFixed(2)} × {asset.bounds.lengthM.toFixed(2)} m
              </div>
            </div>
          </section>

          <div className="flex-1 min-w-0 relative">
            <Canvas shadows="soft" camera={{ position: [2.4, 1.5, 3.2], fov: 40 }} gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }}>
              <color attach="background" args={['#1b1f26']} />
              <SceneLighting contactScale={6} />
              <Center>
                <group rotation={rotation}><primitive object={preview} /></group>
              </Center>
              <OrbitControls makeDefault enableDamping />
            </Canvas>
          </div>
        </div>

        <footer className="h-14 px-4 flex items-center justify-between border-t border-[var(--border-hairline)]">
          <span className="text-[11px] text-[var(--ink-muted)]">{KIND_LABELS[kind]} · unit-scale GLB export</span>
          <div className="flex gap-2">
            <button type="button" onClick={onCancel} className="px-3 py-1.5 rounded text-[var(--ink-muted)] cursor-pointer">Skip</button>
            {error && <p role="alert" className="max-w-lg text-xs text-rose-300">{error}</p>}
            <button
              type="button"
              disabled={busy || !(targetDimensionM > 0) || !(rotatedSize[sizeAxis] > 0) || characterHeightInvalid}
              onClick={() => onConfirm({ rotation, targetDimensionM, sizeAxis, kind })}
              className="px-4 py-1.5 rounded bg-[var(--accent-gizmo)] text-black font-semibold disabled:opacity-50 cursor-pointer"
            >
              {busy ? 'Importing…' : `Mount as ${KIND_LABELS[kind]}`}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
